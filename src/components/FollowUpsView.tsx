import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  LayoutGrid,
  List,
  Loader2,
  Mail,
  MessageCircle,
  Phone,
  Search,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { pipelineApi } from '../lib/pipelineApi';
import type {
  ApplicationStage,
  CandidateProfile,
  FollowUpRecord,
  JobApplication,
  WorkspaceSettings,
} from '../types/cadence';

interface FollowUpsViewProps {
  profile: CandidateProfile;
  jobs: JobApplication[];
  settings: WorkspaceSettings;
  followUpRecords: Record<string, FollowUpRecord>;
  smtpFromAddress?: string | null;
  onUpdateFollowUpRecord: (jobId: string, patch: Partial<FollowUpRecord>) => Promise<void>;
  onUpdateOutcome: (
    job: JobApplication,
    fields: {
      stage?: ApplicationStage;
      appliedDate?: string;
      notes?: string;
      contactEmail?: string;
      contactPhone?: string;
      contactName?: string;
    }
  ) => Promise<void>;
  onOpenJob: (jobId: string) => void;
  onDeleteJob?: (job: JobApplication) => Promise<void>;
  onGoInterviews: () => void;
  onGoQueue: () => void;
  onOpenLogs?: () => void;
}

type FollowUpFilter = 'all' | 'due' | 'awaiting' | 'replied';

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function cleanPhoneForWhatsApp(raw: string): string {
  const digits = (raw || '').replace(/[^\d]/g, '');
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

function getFriendlyPortalName(url?: string, storedPortalName?: string): string {
  if (storedPortalName && storedPortalName.trim()) return storedPortalName.trim();
  if (!url) return 'Portal';
  const low = url.toLowerCase();
  if (low.includes('linkedin.com')) return 'LinkedIn';
  if (low.includes('apna.co')) return 'Apna';
  if (low.includes('naukri.com')) return 'Naukri';
  if (low.includes('internshala.com')) return 'Internshala';
  if (low.includes('shine.com')) return 'Shine';
  if (low.includes('foundit') || low.includes('monsterindia')) return 'Foundit';
  if (low.includes('indeed')) return 'Indeed';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'Portal';
  }
}

function buildFallbackPackage(profile: CandidateProfile, job: JobApplication) {
  const fullName = (profile.fullName || 'Candidate').trim();
  const headline = (profile.headline || job.title || 'Applicant').trim();
  const contactLine = [profile.email, profile.phone, profile.location].filter((v) => v && v.trim()).join(' · ');
  const topSkills = profile.skills.filter(Boolean).slice(0, 8);
  return {
    cv: {
      fullName,
      headline,
      contactLine,
      summary:
        profile.summary?.trim() ||
        `Motivated ${headline} applying for ${job.title} at ${job.company}.`,
      skills: topSkills,
      experiences: (profile.experiences || []).map((ex) => ({
        role: ex.role,
        company: ex.company,
        location: ex.location,
        dates: ex.dates,
        bullets: ex.bullets || [],
      })),
      projects: (profile.projects || []).map((pr) => ({
        name: pr.name,
        context: pr.roleOrContext,
        dates: pr.dates,
        summary: pr.description,
      })),
      education: (profile.education || []).map((ed) => ({
        degree: ed.degree,
        institution: ed.institution,
        dates: ed.dates,
        details: ed.details,
      })),
    },
    coverLetter: {
      date: todayIso(),
      recipientLine: `Hiring Team — ${job.company}`,
      salutation: `Dear ${job.company} Hiring Team,`,
      opening: `I am writing regarding the ${job.title} role at ${job.company}.`,
      bodyParagraphs: [
        profile.summary?.trim() ||
          `I bring relevant experience in ${topSkills.slice(0, 4).join(', ') || 'client servicing and operations'} and would welcome an opportunity to contribute to ${job.company}.`,
        `My tailored CV is attached for your review.`,
      ],
      closing: 'Thank you for your time and consideration.',
      signOff: 'Best regards,',
    },
    tailoringNotes: [`Verified CV tailored for ${job.title} at ${job.company}.`],
    revisionCount: 0,
    generatedAt: new Date().toISOString(),
  };
}

export const FollowUpsView: React.FC<FollowUpsViewProps> = ({
  profile,
  jobs,
  settings,
  followUpRecords,
  smtpFromAddress,
  onUpdateFollowUpRecord,
  onUpdateOutcome,
  onOpenJob,
  onDeleteJob,
  onGoInterviews,
  onGoQueue,
  onOpenLogs,
}) => {
  const [filter, setFilter] = useState<FollowUpFilter>('all');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [sendingJobId, setSendingJobId] = useState<string | null>(null);
  const [sendingStep2JobId, setSendingStep2JobId] = useState<string | null>(null);
  const [findingEmailJobId, setFindingEmailJobId] = useState<string | null>(null);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const today = todayIso();

  const appliedJobs = useMemo(
    () =>
      jobs
        .filter((j) => j.stage === 'applied')
        .sort((a, b) => String(b.appliedDate || '').localeCompare(String(a.appliedDate || ''))),
    [jobs]
  );

  const stats = useMemo(() => {
    let emailSent = 0;
    let dueToday = 0;
    let replied = 0;
    for (const j of appliedJobs) {
      const rec = followUpRecords[j.id];
      if (rec?.emailSent) emailSent += 1;
      if (rec?.responded) replied += 1;
      else if (!rec?.nextFollowUpDueAt || rec.nextFollowUpDueAt <= today) dueToday += 1;
    }
    return {
      total: appliedJobs.length,
      emailSent,
      dueToday,
      replied,
    };
  }, [appliedJobs, followUpRecords, today]);

  const filteredJobs = useMemo(() => {
    return appliedJobs.filter((j) => {
      const rec = followUpRecords[j.id];
      if (filter === 'replied') return Boolean(rec?.responded);
      if (filter === 'due') return !rec?.responded && (!rec?.nextFollowUpDueAt || rec.nextFollowUpDueAt <= today);
      if (filter === 'awaiting') return !rec?.responded;
      return true;
    });
  }, [appliedJobs, followUpRecords, filter, today]);

  async function handleSendStep2Email(job: JobApplication) {
    if (!job.contactEmail) return;
    setSendingStep2JobId(job.id);
    setFeedback(null);
    try {
      const rec = followUpRecords[job.id];
      const portalLabel = getFriendlyPortalName(job.sourceUrl, rec?.portalName);
      const pkg = job.tailoredPackage || buildFallbackPackage(profile, job);
      const candidateName = profile.fullName || 'Candidate';
      const customMessage = rec?.portalApplied
        ? `Dear Hiring Team,\n\nI submitted my application for the ${job.title} position at ${job.company} via ${portalLabel}, and I am following up with my tailored CV and profile directly for your team's verification.\n\nPlease find my tailored CV and cover letter attached. I would welcome the chance to connect.\n\nBest regards,\n${candidateName}${profile.phone ? `\n${profile.phone}` : ''}`
        : undefined;

      const { data } = await pipelineApi.sendEmail({
        to: job.contactEmail,
        replyTo: settings.defaultReplyToEmail || profile.email || undefined,
        subject: rec?.portalApplied
          ? `Application for ${job.title} (Submitted via ${portalLabel}) — ${candidateName}`
          : `Application for ${job.title} — ${candidateName}`,
        customMessage,
        attachCv: true,
        attachCoverLetter: true,
        jobTitle: job.title,
        company: job.company,
        tailoredPackage: pkg,
      });

      await onUpdateFollowUpRecord(job.id, {
        emailSent: true,
        emailSentAt: today,
        emailFrom: data.from || smtpFromAddress || '',
        emailMessageId: data.messageId || '',
        emailError: '',
        emailSkipped: false,
      });
      setFeedback({
        tone: 'ok',
        text: `Step 2 application email + CV sent to ${job.contactEmail}${data.from ? ` from ${data.from}` : ''}${data.messageId ? ` (ID ${data.messageId})` : ''}.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not send Step 2 application email.';
      await onUpdateFollowUpRecord(job.id, { emailError: msg }).catch(() => undefined);
      setFeedback({
        tone: 'err',
        text: msg,
      });
    } finally {
      setSendingStep2JobId(null);
    }
  }

  async function handleSendFollowUp(job: JobApplication) {
    if (!job.contactEmail) return;
    setSendingJobId(job.id);
    setFeedback(null);
    try {
      const current = followUpRecords[job.id] || { followUpCount: 0 };
      const nextNum = (current.followUpCount || 0) + 1;
      const { data } = await pipelineApi.sendFollowUpEmail({
        to: job.contactEmail,
        replyTo: settings.defaultReplyToEmail || profile.email || undefined,
        candidateName: profile.fullName || 'Candidate',
        candidateHeadline: profile.headline || undefined,
        candidatePhone: profile.phone || undefined,
        jobTitle: job.title,
        company: job.company,
        appliedDate: job.appliedDate || today,
        followUpNumber: nextNum,
        attachCv: Boolean(job.tailoredPackage),
        tailoredPackage: job.tailoredPackage || null,
      });
      await onUpdateFollowUpRecord(job.id, {
        followUpCount: nextNum,
        lastEmailFollowUpAt: today,
        nextFollowUpDueAt: addDaysIso(4),
      });
      setFeedback({
        tone: 'ok',
        text: `Follow-up #${nextNum} sent to ${job.contactEmail}${data.from ? ` from ${data.from}` : ''} for ${job.company}.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Could not send follow-up email.',
      });
    } finally {
      setSendingJobId(null);
    }
  }

  async function handleFindHrEmail(job: JobApplication) {
    setFindingEmailJobId(job.id);
    setFeedback(null);
    try {
      const { data } = await pipelineApi.findContact({
        company: job.company,
        title: job.title,
        sourceUrl: job.sourceUrl,
        description: job.description,
        location: job.location,
      });
      if (data.contactEmail || data.contactPhone) {
        await onUpdateOutcome(job, {
          contactEmail: data.contactEmail || job.contactEmail || '',
          contactPhone: data.contactPhone || job.contactPhone || '',
          contactName: data.contactName || job.contactName || '',
        });
        setFeedback({
          tone: 'ok',
          text: data.contactEmail
            ? `Found HR contact ${data.contactEmail} for ${job.company}.`
            : `Found phone ${data.contactPhone} for ${job.company}.`,
        });
      } else {
        setFeedback({
          tone: 'err',
          text: `No public HR email found for ${job.company} — you can check status on the portal link.`,
        });
      }
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Contact lookup failed.',
      });
    } finally {
      setFindingEmailJobId(null);
    }
  }

  async function handleExportExcel() {
    setExportingExcel(true);
    setFeedback(null);
    try {
      const filename = await pipelineApi.downloadApplicationsExcel({
        jobs: appliedJobs,
        followUpRecords,
        candidateName: profile.fullName,
      });
      setFeedback({ tone: 'ok', text: `Downloaded ${filename}.` });
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Excel export failed.',
      });
    } finally {
      setExportingExcel(false);
    }
  }

  const replyToAddress = settings.defaultReplyToEmail || profile.email || '';

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E4E4E7] pb-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#18181B]">Follow-Ups</h1>
          <p className="text-sm text-[#52525B] mt-1">
            Two-step application confirmation (portal + HR email) and scheduled follow-ups for every role you applied to.
          </p>
          {(smtpFromAddress || replyToAddress) && (
            <p className="text-xs text-[#71717A] mt-1">
              {smtpFromAddress ? `Outbound sender: ${smtpFromAddress}` : 'Outbound SMTP configured'}
              {replyToAddress ? ` · Employer replies go to ${replyToAddress}` : ''}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenLogs && (
            <button
              type="button"
              onClick={onOpenLogs}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
            >
              View Logs
            </button>
          )}
          <button
            type="button"
            disabled={exportingExcel || appliedJobs.length === 0}
            onClick={() => void handleExportExcel()}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45"
          >
            {exportingExcel ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            Download Excel
          </button>
        </div>
      </div>

      {/* 4 Clean Summary Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Total Applied', value: stats.total },
          { label: 'HR Email Sent', value: stats.emailSent },
          { label: 'Follow-Up Due', value: stats.dueToday },
          { label: 'Employer Replied', value: stats.replied },
        ].map((metric) => (
          <div key={metric.label} className="bg-white border border-[#E4E4E7] rounded-lg px-4 py-3.5">
            <div className="text-xs text-[#71717A]">{metric.label}</div>
            <div className="text-2xl font-semibold font-mono tabular-nums text-[#18181B] mt-1">
              {metric.value}
            </div>
          </div>
        ))}
      </div>

      {/* Filter Bar + List/Grid Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              ['all', `All Applied (${stats.total})`],
              ['due', `Follow-Up Due (${stats.dueToday})`],
              ['awaiting', `Awaiting Reply (${stats.total - stats.replied})`],
              ['replied', `Replied (${stats.replied})`],
            ] as Array<[FollowUpFilter, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors ${
                filter === id
                  ? 'bg-[#0F172A] text-white border-[#0F172A]'
                  : 'bg-white text-[#52525B] border-[#E4E4E7] hover:text-[#18181B]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="inline-flex items-center p-0.5 bg-[#F8F9FA] border border-[#E4E4E7] rounded-md">
          <button
            type="button"
            onClick={() => setViewMode('list')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded transition-colors ${
              viewMode === 'list' ? 'bg-white text-[#0F172A] shadow-xs' : 'text-[#52525B] hover:text-[#18181B]'
            }`}
          >
            <List className="w-3.5 h-3.5" />
            List
          </button>
          <button
            type="button"
            onClick={() => setViewMode('grid')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded transition-colors ${
              viewMode === 'grid' ? 'bg-white text-[#0F172A] shadow-xs' : 'text-[#52525B] hover:text-[#18181B]'
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            Grid
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-md border text-xs bg-white ${
            feedback.tone === 'ok'
              ? 'border-[#15803D]/30 text-[#15803D]'
              : 'border-[#B91C1C]/30 text-[#B91C1C]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Applied Jobs List */}
      {filteredJobs.length === 0 ? (
        <div className="bg-white border border-[#E4E4E7] rounded-lg p-10 text-center space-y-3">
          <div className="text-base font-semibold text-[#18181B]">
            {appliedJobs.length === 0 ? 'No submitted applications yet' : 'No applications match this filter'}
          </div>
          <p className="text-sm text-[#52525B] max-w-md mx-auto">
            {appliedJobs.length === 0
              ? 'Once Auto-Apply finishes a job from your Apply Queue, it automatically moves here for tracking and follow-ups.'
              : 'Try switching back to All Applied to see your full history.'}
          </p>
          {appliedJobs.length === 0 && (
            <div className="pt-2">
              <button
                type="button"
                onClick={onGoQueue}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md"
              >
                Open Apply Queue
              </button>
            </div>
          )}
        </div>
      ) : viewMode === 'grid' ? (
        <div className="bg-white border border-[#E4E4E7] rounded-lg overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-[#F8F9FA] text-[#52525B] border-b border-[#E4E4E7] text-left">
                <th className="px-3 py-2.5 font-semibold border-r border-[#E4E4E7] w-10">#</th>
                <th className="px-3 py-2.5 font-semibold border-r border-[#E4E4E7]">Role</th>
                <th className="px-3 py-2.5 font-semibold border-r border-[#E4E4E7]">Company</th>
                <th className="px-3 py-2.5 font-semibold border-r border-[#E4E4E7]">Location</th>
                <th className="px-3 py-2.5 font-semibold border-r border-[#E4E4E7]">Portal Status</th>
                <th className="px-3 py-2.5 font-semibold border-r border-[#E4E4E7]">HR Contact</th>
                <th className="px-3 py-2.5 font-semibold border-r border-[#E4E4E7]">Applied</th>
                <th className="px-3 py-2.5 font-semibold border-r border-[#E4E4E7]">Next Follow-Up</th>
                <th className="px-3 py-2.5 font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredJobs.map((job, idx) => {
                const rec = followUpRecords[job.id];
                const portalDone = Boolean(rec?.portalApplied);
                const emailDone = Boolean(rec?.emailSent);
                const portalLabel = getFriendlyPortalName(job.sourceUrl, rec?.portalName);

                return (
                  <tr key={job.id} className="border-b border-[#E4E4E7] hover:bg-[#F8F9FA]/70">
                    <td className="px-3 py-2 font-mono text-[#71717A] border-r border-[#E4E4E7]">{idx + 1}</td>
                    <td className="px-3 py-2 font-medium text-[#18181B] border-r border-[#E4E4E7] max-w-[200px] truncate" title={job.title}>
                      {job.title}
                    </td>
                    <td className="px-3 py-2 text-[#18181B] border-r border-[#E4E4E7] max-w-[150px] truncate" title={job.company}>
                      {job.company}
                    </td>
                    <td className="px-3 py-2 text-[#52525B] border-r border-[#E4E4E7] max-w-[130px] truncate">
                      {job.location || 'India'}
                    </td>
                    <td className="px-3 py-2 border-r border-[#E4E4E7] whitespace-nowrap">
                      {portalDone ? (
                        <span className="text-[#15803D] font-medium">{portalLabel} Applied</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void onUpdateFollowUpRecord(job.id, { portalApplied: true })}
                          title="Click to mark as confirmed on portal"
                          className="text-[#B45309] font-medium hover:underline"
                        >
                          {portalLabel} Confirmation Pending
                        </button>
                      )}
                    </td>
                    <td className="px-3 py-2 border-r border-[#E4E4E7] text-[#52525B] max-w-[180px] truncate">
                      {job.contactEmail || job.contactPhone || '—'}
                    </td>
                    <td className="px-3 py-2 font-mono text-[#52525B] border-r border-[#E4E4E7] whitespace-nowrap">
                      {job.appliedDate || today}
                    </td>
                    <td className="px-3 py-2 font-mono text-[#52525B] border-r border-[#E4E4E7] whitespace-nowrap">
                      {rec?.responded ? 'Replied' : rec?.nextFollowUpDueAt || '—'}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        {job.contactEmail ? (
                          <button
                            type="button"
                            disabled={sendingJobId === job.id || sendingStep2JobId === job.id}
                            onClick={() => void (emailDone ? handleSendFollowUp(job) : handleSendStep2Email(job))}
                            className="px-2 py-1 text-[11px] font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded disabled:opacity-45"
                          >
                            {emailDone ? 'Follow Up' : 'Send Email'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={findingEmailJobId === job.id}
                            onClick={() => void handleFindHrEmail(job)}
                            className="px-2 py-1 text-[11px] font-medium text-[#18181B] border border-[#E4E4E7] rounded hover:bg-white disabled:opacity-45"
                          >
                            Find Email
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenJob(job.id)}
                          className="px-2 py-1 text-[11px] text-[#52525B] border border-[#E4E4E7] rounded hover:text-[#18181B]"
                        >
                          Open
                        </button>
                        {onDeleteJob && (
                          <button
                            type="button"
                            onClick={() => void onDeleteJob(job)}
                            title="Delete record"
                            className="p-1 text-[#71717A] hover:text-[#B91C1C]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredJobs.map((job) => {
            const rec = followUpRecords[job.id];
            const portalDone = Boolean(rec?.portalApplied);
            const emailDone = Boolean(rec?.emailSent);
            const portalLabel = getFriendlyPortalName(job.sourceUrl, rec?.portalName);
            const followUpCount = rec?.followUpCount || 0;
            const waPhone = cleanPhoneForWhatsApp(job.contactPhone || '');
            const waText = encodeURIComponent(
              `Hello, I am ${profile.fullName || 'a candidate'}. I recently applied for the ${job.title} role at ${job.company} and wanted to politely check on next steps.`
            );

            return (
              <div key={job.id} className="bg-white border border-[#E4E4E7] rounded-lg p-4 sm:p-5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <h2 className="text-sm font-semibold text-[#18181B]">{job.title}</h2>
                    <div className="text-xs text-[#52525B] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-medium text-[#18181B]">{job.company}</span>
                      <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                      <span>{job.location || 'India'}</span>
                      <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                      <span>Applied {job.appliedDate || today}</span>
                    </div>

                    <div className="text-xs flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5">
                      <span className={portalDone ? 'text-[#15803D] font-medium' : 'text-[#B45309] font-medium'}>
                        {portalDone ? `Step 1: Applied on ${portalLabel}` : `Step 1: ${portalLabel} Confirmation Pending`}
                      </span>
                      {!portalDone && (
                        <button
                          type="button"
                          onClick={() => void onUpdateFollowUpRecord(job.id, { portalApplied: true })}
                          className="text-[11px] font-medium text-[#0F172A] underline hover:no-underline"
                        >
                          Mark Confirmed
                        </button>
                      )}
                      <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                      {emailDone ? (
                        <span className="text-[#15803D] font-medium">
                          Step 2: Emailed {job.contactEmail || 'HR'}
                          {rec?.emailFrom ? ` via ${rec.emailFrom}` : ''}
                        </span>
                      ) : rec?.emailError ? (
                        <span className="text-[#B91C1C] font-medium">
                          Step 2 Email Failed: {rec.emailError}
                        </span>
                      ) : job.contactEmail ? (
                        <span className="text-[#B45309] font-medium">
                          Step 2: Application email pending ({job.contactEmail})
                        </span>
                      ) : (
                        <span className="text-[#71717A]">Step 2: No public HR email found</span>
                      )}
                      {followUpCount > 0 && (
                        <>
                          <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                          <span className="text-[#52525B] font-mono tabular-nums">
                            {followUpCount} follow-up{followUpCount > 1 ? 's' : ''} sent
                          </span>
                        </>
                      )}
                      {rec?.responded ? (
                        <>
                          <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                          <span className="text-[#15803D] font-semibold">Employer Replied</span>
                        </>
                      ) : rec?.nextFollowUpDueAt ? (
                        <>
                          <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                          <span className={rec.nextFollowUpDueAt <= today ? 'text-[#B45309] font-medium' : 'text-[#71717A]'}>
                            {rec.nextFollowUpDueAt <= today
                              ? 'Follow-up due today'
                              : `Next follow-up ${rec.nextFollowUpDueAt}`}
                          </span>
                        </>
                      ) : null}
                    </div>
                    {rec?.emailMessageId && (
                      <div className="text-[11px] font-mono text-[#71717A] break-all">
                        Receipt ID: {rec.emailMessageId}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {job.contactEmail ? (
                      <>
                        {!emailDone && (
                          <button
                            type="button"
                            disabled={sendingStep2JobId === job.id || sendingJobId === job.id}
                            onClick={() => void handleSendStep2Email(job)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-45"
                          >
                            {sendingStep2JobId === job.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Mail className="w-3.5 h-3.5" />
                            )}
                            Send Step 2 Email + CV
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={sendingJobId === job.id || sendingStep2JobId === job.id}
                          onClick={() => void handleSendFollowUp(job)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md disabled:opacity-45 ${
                            emailDone
                              ? 'text-white bg-[#0F172A] hover:bg-[#1E293B]'
                              : 'text-[#18181B] bg-white border border-[#E4E4E7] hover:bg-[#F8F9FA]'
                          }`}
                        >
                          {sendingJobId === job.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                          Send Follow-Up Email
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={findingEmailJobId === job.id}
                        onClick={() => void handleFindHrEmail(job)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45"
                      >
                        {findingEmailJobId === job.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Search className="w-3.5 h-3.5" />
                        )}
                        Find HR Email
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        void onUpdateOutcome(job, { stage: 'interview' }).then(() => onGoInterviews());
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#15803D] border border-[#15803D]/30 rounded-md hover:bg-[#F8F9FA]"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      Move to Interviews
                    </button>
                  </div>
                </div>

                {/* Secondary Contact & Document Row */}
                <div className="pt-2 border-t border-[#E4E4E7] flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-3 text-[#52525B]">
                    {job.contactEmail && (
                      <span className="inline-flex items-center gap-1.5">
                        <Mail className="w-3.5 h-3.5 text-[#71717A]" />
                        {job.contactEmail}
                      </span>
                    )}
                    {job.contactPhone && (
                      <>
                        <a
                          href={`tel:${job.contactPhone}`}
                          className="inline-flex items-center gap-1 text-[#18181B] hover:underline"
                        >
                          <Phone className="w-3.5 h-3.5 text-[#71717A]" />
                          {job.contactPhone}
                        </a>
                        {waPhone && (
                          <a
                            href={`https://wa.me/${waPhone}?text=${waText}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[#15803D] hover:underline font-medium"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            WhatsApp
                          </a>
                        )}
                      </>
                    )}
                    {!job.contactEmail && !job.contactPhone && (
                      <span className="text-[#71717A]">
                        No public HR contact yet — use Find HR Email or check portal link.
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() =>
                        void onUpdateFollowUpRecord(job.id, {
                          responded: !rec?.responded,
                        })
                      }
                      className="inline-flex items-center gap-1 text-xs text-[#52525B] hover:text-[#18181B]"
                    >
                      <CheckCircle2 className={`w-3.5 h-3.5 ${rec?.responded ? 'text-[#15803D]' : ''}`} />
                      {rec?.responded ? 'Marked Replied' : 'Mark Replied'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenJob(job.id)}
                      className="inline-flex items-center gap-1 text-xs text-[#52525B] hover:text-[#18181B]"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      CV &amp; Letter
                    </button>
                    {job.sourceUrl && (
                      <a
                        href={job.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-[#52525B] hover:text-[#18181B]"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Portal
                      </a>
                    )}
                    {onDeleteJob && (
                      <button
                        type="button"
                        onClick={() => void onDeleteJob(job)}
                        className="inline-flex items-center gap-1 text-xs text-[#71717A] hover:text-[#B91C1C]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
