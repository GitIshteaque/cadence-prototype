import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileEdit,
  Loader2,
  Mail,
  MessageSquare,
  Phone,
  Printer,
  RefreshCw,
  Scale,
  Search,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { pipelineApi } from '../lib/pipelineApi';
import { PrintableDocumentSheet } from './PrintableDocumentSheet';
import {
  APPLICATION_STAGES,
  sanitizeSafeHttpUrl,
  type ApplicationStage,
  type CandidateProfile,
  type FitEvaluation,
  type InterviewPrep,
  type JobApplication,
  type ReviewAudit,
  type TailoredPackage,
  type WorkspaceSettings,
} from '../types/cadence';

interface ApplicationStudioViewProps {
  job: JobApplication;
  profile: CandidateProfile;
  settings: WorkspaceSettings;
  profileReady: boolean;
  initialTab?: StudioTab | null;
  autoFocusEmail?: boolean;
  onClearStudioIntent?: () => void;
  onBack: () => void;
  onGoProfile: () => void;
  onLaunchBrowserAgent?: (jobId: string) => void;
  onEmailSent?: (job: JobApplication, toEmail: string) => Promise<void>;
  onSkipEmailToFollowUp?: (job: JobApplication) => Promise<void>;
  onSaveEvaluation: (job: JobApplication, evaluation: FitEvaluation) => Promise<void>;
  onSaveTailoredPackage: (
    job: JobApplication,
    pkg: TailoredPackage,
    clearReview?: boolean
  ) => Promise<void>;
  onSaveReviewAudit: (
    job: JobApplication,
    audit: ReviewAudit,
    updatedPkg?: TailoredPackage
  ) => Promise<void>;
  onSaveInterviewPrep: (job: JobApplication, prep: InterviewPrep) => Promise<void>;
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
}

export type StudioTab = 'fit' | 'studio' | 'print' | 'interview';

export function ApplicationStudioView({
  job,
  profile,
  settings,
  profileReady,
  initialTab,
  autoFocusEmail = false,
  onClearStudioIntent,
  onBack,
  onGoProfile,
  onLaunchBrowserAgent,
  onEmailSent,
  onSkipEmailToFollowUp,
  onSaveEvaluation,
  onSaveTailoredPackage,
  onSaveReviewAudit,
  onSaveInterviewPrep,
  onUpdateOutcome,
}: ApplicationStudioViewProps) {
  const [activeTab, setActiveTab] = useState<StudioTab>(initialTab || 'fit');
  const [pendingAutoOpenEmail, setPendingAutoOpenEmail] = useState(false);
  const [busyStage, setBusyStage] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Editable draft state for manual tweaks
  const [editablePkg, setEditablePkg] = useState<TailoredPackage | null>(job.tailoredPackage || null);
  const [pkgDirty, setPkgDirty] = useState(false);
  const [extraRevisionNotes, setExtraRevisionNotes] = useState('');

  // Outcome notes, applied date & company contact local state
  const [notesDraft, setNotesDraft] = useState(job.notes || '');
  const [appliedDateDraft, setAppliedDateDraft] = useState(job.appliedDate || '');
  const [contactEmailDraft, setContactEmailDraft] = useState(job.contactEmail || '');
  const [contactPhoneDraft, setContactPhoneDraft] = useState(job.contactPhone || '');
  const [contactNameDraft, setContactNameDraft] = useState(job.contactName || '');
  const [findingContact, setFindingContact] = useState(false);
  const [notesDirty, setNotesDirty] = useState(false);
  const [showFullDesc, setShowFullDesc] = useState(false);
  const [expandedQuestionId, setExpandedQuestionId] = useState<string | null>(null);

  useEffect(() => {
    setEditablePkg(job.tailoredPackage || null);
    setPkgDirty(false);
    setNotesDraft(job.notes || '');
    setAppliedDateDraft(job.appliedDate || '');
    setContactEmailDraft(job.contactEmail || '');
    setContactPhoneDraft(job.contactPhone || '');
    setContactNameDraft(job.contactName || '');
    setNotesDirty(false);
    setError(null);
  }, [
    job.id,
    job.tailoredPackage,
    job.notes,
    job.appliedDate,
    job.contactEmail,
    job.contactPhone,
    job.contactName,
  ]);

  // Handle 2-step workflow redirect from Browser Agent or Follow-Up Session directly to CV & SMTP Email
  useEffect(() => {
    if (!autoFocusEmail && !initialTab) return;
    if (autoFocusEmail) {
      onClearStudioIntent?.();
      setActiveTab('print');
      if (job.tailoredPackage) {
        setPendingAutoOpenEmail(true);
        setStatusNote(
          `Step 2 of 2 (Email Application): Tailored CV & Cover Letter for ${job.company} are ready below. Review the HR email and send via SMTP, or click "Skip Email → Follow-Up Session".`
        );
      } else if (profileReady) {
        setStatusNote(
          `Step 2 of 2: Generating your tailored CV & Cover Letter for ${job.company} before focusing SMTP Email...`
        );
        void runDrafter({ openPrintWithEmail: true });
      }
      return;
    }
    if (initialTab) {
      setActiveTab(initialTab);
      onClearStudioIntent?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, initialTab, autoFocusEmail]);

  const isLocked = job.stage === 'signed';
  const safeJobUrl = sanitizeSafeHttpUrl(job.sourceUrl);

  async function runEvaluation() {
    if (!profileReady) {
      setError('Complete and save your Candidate Profile before evaluating job fit.');
      return;
    }
    setError(null);
    setStatusNote(null);
    setBusyStage('Evaluating hard gates and 5 fit dimensions...');
    try {
      const { data, durationMs } = await pipelineApi.evaluateFit(profile, job);
      await onSaveEvaluation(job, data);
      setStatusNote(`Fit evaluation completed in ${(durationMs / 1000).toFixed(1)}s.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fit evaluation failed.');
    } finally {
      setBusyStage(null);
    }
  }

  async function runDrafter(options?: { openPrintWithEmail?: boolean }) {
    if (!profileReady) {
      setError('Complete and save your Candidate Profile before drafting documents.');
      return;
    }
    setError(null);
    setStatusNote(null);
    setBusyStage('Drafter Agent tailoring CV and Cover Letter strictly from your master profile...');
    try {
      const { data, durationMs } = await pipelineApi.draftPackage(profile, job, job.evaluation);
      await onSaveTailoredPackage(job, data, true);
      setEditablePkg(data);
      setPkgDirty(false);
      if (options?.openPrintWithEmail) {
        setActiveTab('print');
        setPendingAutoOpenEmail(true);
        setStatusNote(
          `Tailored CV & Cover Letter generated in ${(durationMs / 1000).toFixed(1)}s. Step 2 SMTP Email panel is open and focused below.`
        );
      } else {
        setActiveTab('studio');
        setStatusNote(`Initial tailored draft generated in ${(durationMs / 1000).toFixed(1)}s.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Drafter agent failed.');
    } finally {
      setBusyStage(null);
    }
  }

  async function saveManualDraftEdits() {
    if (!editablePkg || isLocked) return;
    setError(null);
    setBusyStage('Saving manual document edits...');
    try {
      await onSaveTailoredPackage(job, editablePkg, false);
      setPkgDirty(false);
      setStatusNote('Manual edits saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save edits.');
    } finally {
      setBusyStage(null);
    }
  }

  async function runReviewer() {
    const targetPkg = editablePkg || job.tailoredPackage;
    if (!targetPkg) {
      setError('Generate a tailored draft first before running the Reviewer Agent.');
      return;
    }
    setError(null);
    setStatusNote(null);
    setBusyStage(`Reviewer Agent researching ${job.company} live and auditing truthfulness & ATS fit...`);
    try {
      if (pkgDirty) {
        await onSaveTailoredPackage(job, targetPkg, false);
        setPkgDirty(false);
      }
      const { data, durationMs } = await pipelineApi.reviewPackage(profile, job, targetPkg);
      await onSaveReviewAudit(job, data);
      setStatusNote(`Company research and audit finished in ${(durationMs / 1000).toFixed(1)}s.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reviewer audit failed.');
    } finally {
      setBusyStage(null);
    }
  }

  async function runRevisions() {
    const targetPkg = editablePkg || job.tailoredPackage;
    if (!targetPkg || !job.reviewAudit) return;
    setError(null);
    setStatusNote(null);
    setBusyStage('Applying reviewer critiques and fixing truthfulness flags...');
    try {
      const { data, durationMs } = await pipelineApi.revisePackage(
        profile,
        job,
        targetPkg,
        job.reviewAudit,
        extraRevisionNotes.trim() || undefined
      );
      await onSaveReviewAudit(job, job.reviewAudit, data);
      setEditablePkg(data);
      setPkgDirty(false);
      setExtraRevisionNotes('');
      setStatusNote(`Revisions applied in ${(durationMs / 1000).toFixed(1)}s. Ready for Print PDF or another audit pass.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Revision loop failed.');
    } finally {
      setBusyStage(null);
    }
  }

  async function runInterviewPrep() {
    if (!profileReady) {
      setError('Complete and save your Candidate Profile before generating interview prep.');
      return;
    }
    setError(null);
    setStatusNote(null);
    setBusyStage('Building tailored screening, technical, and STAR behavioral prep pack...');
    try {
      const { data, durationMs } = await pipelineApi.generateInterviewPrep(
        profile,
        job,
        editablePkg || job.tailoredPackage,
        job.reviewAudit
      );
      await onSaveInterviewPrep(job, data);
      setStatusNote(`Interview prep pack generated in ${(durationMs / 1000).toFixed(1)}s.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Interview prep generation failed.');
    } finally {
      setBusyStage(null);
    }
  }

  async function togglePracticed(questionId: string) {
    if (!job.interviewPrep || isLocked) return;
    const current = job.interviewPrep.practicedIds || [];
    const next = current.includes(questionId)
      ? current.filter((id) => id !== questionId)
      : [...current, questionId];
    await onSaveInterviewPrep(job, { ...job.interviewPrep, practicedIds: next });
  }

  async function handleSaveNotes() {
    if (isLocked) return;
    setError(null);
    try {
      await onUpdateOutcome(job, {
        notes: notesDraft,
        appliedDate: appliedDateDraft,
        contactEmail: contactEmailDraft,
        contactPhone: contactPhoneDraft,
        contactName: contactNameDraft,
      });
      setNotesDirty(false);
      setStatusNote('Company contacts, notes, and application date saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save contact & notes.');
    }
  }

  async function handleFindContact() {
    if (isLocked) return;
    setError(null);
    setStatusNote(null);
    setFindingContact(true);
    try {
      const { data } = await pipelineApi.findContact({
        company: job.company,
        title: job.title,
        sourceUrl: job.sourceUrl,
        description: job.description,
        location: job.location,
      });
      const nextEmail = data.contactEmail || contactEmailDraft;
      const nextPhone = data.contactPhone || contactPhoneDraft;
      const nextName = data.contactName || contactNameDraft;
      setContactEmailDraft(nextEmail);
      setContactPhoneDraft(nextPhone);
      setContactNameDraft(nextName);

      if (nextEmail !== (job.contactEmail || '') || nextPhone !== (job.contactPhone || '') || nextName !== (job.contactName || '')) {
        await onUpdateOutcome(job, {
          contactEmail: nextEmail,
          contactPhone: nextPhone,
          contactName: nextName,
        });
        setNotesDirty(false);
      }
      setStatusNote(data.sourceNote);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not look up company contact details.');
    } finally {
      setFindingContact(false);
    }
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6 pb-16">
      {/* Screen-only Studio Header */}
      <div className="no-print space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 border-b border-[#E4E4E7] pb-5">
          <div className="space-y-1.5 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#52525B] hover:text-[#18181B]"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Applications
            </button>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-2xl font-semibold tracking-tight text-[#18181B]">{job.title}</h1>
              {safeJobUrl && (
                <a
                  href={safeJobUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-[#52525B] hover:text-[#0F172A] underline underline-offset-2"
                >
                  Original Posting
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
              {safeJobUrl && onLaunchBrowserAgent && (
                <button
                  type="button"
                  onClick={() => onLaunchBrowserAgent(job.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] transition-colors"
                >
                  <Bot className="w-3.5 h-3.5" />
                  Agent Apply on Portal
                </button>
              )}
            </div>
            <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-xs text-[#52525B]">
              <span className="font-medium text-[#18181B]">{job.company}</span>
              <span aria-hidden="true">·</span>
              <span>{job.location}</span>
              <span aria-hidden="true">·</span>
              <span>{job.workMode}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{job.compensation}</span>
              {job.fitScore >= 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono font-semibold text-[#18181B] tabular-nums">
                    Fit {job.fitScore}/100
                  </span>
                </>
              )}
              {job.contactEmail && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 font-mono text-[#15803D]">
                    <Mail className="w-3 h-3" />
                    {job.contactEmail}
                  </span>
                </>
              )}
              {job.contactPhone && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 font-mono text-[#15803D]">
                    <Phone className="w-3 h-3" />
                    {job.contactPhone}
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Outcome Stage Selector + 1-Click Reject */}
          <div className="flex items-center flex-wrap gap-2.5 shrink-0">
            {isLocked ? (
              <div className="px-3 py-1.5 text-xs font-semibold text-[#15803D] bg-white border border-[#15803D]/30 rounded-md">
                Signed Contract (Record Locked)
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2">
                  <label className="text-xs text-[#52525B]" htmlFor="studio-stage">
                    Stage
                  </label>
                  <select
                    id="studio-stage"
                    value={job.stage}
                    onChange={(e) => {
                      const nextStage = e.target.value as ApplicationStage;
                      const autoDate =
                        nextStage === 'applied' && !appliedDateDraft
                          ? new Date().toISOString().slice(0, 10)
                          : appliedDateDraft;
                      setAppliedDateDraft(autoDate);
                      void onUpdateOutcome(job, { stage: nextStage, appliedDate: autoDate });
                    }}
                    className="px-3 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md"
                  >
                    {APPLICATION_STAGES.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.label}
                      </option>
                    ))}
                  </select>
                </div>
                {job.stage !== 'rejected' ? (
                  <button
                    type="button"
                    onClick={() => {
                      void onUpdateOutcome(job, { stage: 'rejected' });
                      setStatusNote(`Marked "${job.title}" at ${job.company} as Rejected.`);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#B91C1C] bg-white border border-[#B91C1C]/30 rounded-md hover:bg-[#FEF2F2] whitespace-nowrap"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Reject
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      void onUpdateOutcome(job, { stage: 'saved' });
                      setStatusNote(`Restored "${job.title}" back to Saved.`);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#52525B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] whitespace-nowrap"
                  >
                    Restore Role
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Studio Sub-Navigation */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 bg-white border border-[#E4E4E7] rounded-md overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab('fit')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                activeTab === 'fit' ? 'bg-[#0F172A] text-white' : 'text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              <Scale className="w-3.5 h-3.5" />
              Fit & Hard Gates
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('studio')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                activeTab === 'studio'
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              <FileEdit className="w-3.5 h-3.5" />
              Drafter & Reviewer
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('print')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                activeTab === 'print'
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              <Printer className="w-3.5 h-3.5" />
              PDF &amp; Share
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('interview')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                activeTab === 'interview'
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              Interview Prep
            </button>
          </div>

          {!profileReady && (
            <button
              type="button"
              onClick={onGoProfile}
              className="text-xs font-medium text-[#B45309] underline underline-offset-2 text-left"
            >
              Finish setting up your Candidate Profile to unlock AI stages
            </button>
          )}
        </div>

        {/* Busy / Error / Notice Banners */}
        {busyStage && (
          <div className="p-4 bg-white border border-[#0F172A]/20 rounded-md flex items-center gap-3 text-sm text-[#18181B]">
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            <span>{busyStage}</span>
          </div>
        )}
        {error && (
          <div className="p-4 bg-white border border-[#B91C1C]/30 rounded-md text-sm text-[#B91C1C]">
            {error}
          </div>
        )}
        {statusNote && !error && !busyStage && (
          <div className="p-3.5 bg-white border border-[#15803D]/30 rounded-md text-sm text-[#15803D]">
            {statusNote}
          </div>
        )}
      </div>

      {/* ==================================================================== */}
      {/* TAB 1: FIT EVALUATION & HARD GATES                                   */}
      {/* ==================================================================== */}
      {activeTab === 'fit' && (
        <div className="no-print space-y-6">
          {!job.evaluation ? (
            <div className="bg-white border border-[#E4E4E7] rounded-lg p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[#18181B]">Run Hard-Gate Fit Evaluation</h2>
                <p className="text-sm text-[#52525B] max-w-xl">
                  Test this posting against your non-negotiable criteria and score skills, seniority, domain fit,
                  logistics, and trajectory before drafting tailored documents.
                </p>
              </div>
              <button
                type="button"
                disabled={Boolean(busyStage) || isLocked}
                onClick={runEvaluation}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Sparkles className="w-4 h-4" />
                Evaluate Fit
              </button>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Summary Strip */}
              <div className="bg-white border border-[#E4E4E7] rounded-lg p-6 flex flex-col md:flex-row md:items-center justify-between gap-6">
                <div className="flex items-baseline gap-5">
                  <div>
                    <div className="text-xs text-[#52525B]">Overall Fit Score</div>
                    <div className="text-3xl font-semibold font-mono tabular-nums text-[#18181B] mt-0.5">
                      {job.evaluation.overallScore}
                      <span className="text-base text-[#71717A] font-normal">/100</span>
                    </div>
                  </div>
                  <div className="h-10 w-px bg-[#E4E4E7]" />
                  <div>
                    <div className="text-xs text-[#52525B]">Recommendation</div>
                    <div
                      className={`text-lg font-semibold mt-0.5 ${
                        job.evaluation.verdict === 'Strong Match'
                          ? 'text-[#15803D]'
                          : job.evaluation.verdict === 'Skip'
                            ? 'text-[#B91C1C]'
                            : job.evaluation.verdict === 'Stretch'
                              ? 'text-[#B45309]'
                              : 'text-[#0F172A]'
                      }`}
                    >
                      {job.evaluation.verdict}
                    </div>
                  </div>
                  <div className="h-10 w-px bg-[#E4E4E7]" />
                  <div>
                    <div className="text-xs text-[#52525B]">Hard Gates</div>
                    <div
                      className={`text-sm font-semibold mt-1 ${
                        job.evaluation.hardGatesPassed ? 'text-[#15803D]' : 'text-[#B91C1C]'
                      }`}
                    >
                      {job.evaluation.hardGatesPassed ? 'All Cleared' : 'Gate Violation'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {!isLocked && (
                    <button
                      type="button"
                      disabled={Boolean(busyStage)}
                      onClick={runEvaluation}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-50 whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Re-evaluate
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={Boolean(busyStage)}
                    onClick={() => {
                      if (job.tailoredPackage) {
                        setActiveTab('studio');
                      } else {
                        void runDrafter();
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
                  >
                    <FileEdit className="w-3.5 h-3.5" />
                    {job.tailoredPackage ? 'Open Drafter Studio' : 'Tailor CV & Cover Letter'}
                  </button>
                </div>
              </div>

              {/* Positioning Angle */}
              {job.evaluation.positioningAngle && (
                <div className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-1.5">
                  <div className="text-xs font-medium text-[#52525B]">Recommended Positioning Angle</div>
                  <p className="text-sm text-[#18181B] leading-relaxed">{job.evaluation.positioningAngle}</p>
                </div>
              )}

              {/* Hard Gates & 5 Dimensions Grid */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-4">
                  <h2 className="text-base font-semibold text-[#18181B]">Hard-Gate Audit</h2>
                  <div className="divide-y divide-[#E4E4E7]">
                    {job.evaluation.hardGateChecks.map((check, i) => (
                      <div key={i} className="py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-4">
                        <div className="space-y-0.5">
                          <div className="text-sm font-medium text-[#18181B]">{check.gate}</div>
                          <p className="text-xs text-[#52525B] leading-relaxed">{check.reason}</p>
                        </div>
                        <span
                          className={`text-xs font-mono font-semibold uppercase shrink-0 ${
                            check.status === 'pass'
                              ? 'text-[#15803D]'
                              : check.status === 'fail'
                                ? 'text-[#B91C1C]'
                                : 'text-[#B45309]'
                          }`}
                        >
                          {check.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-4">
                  <h2 className="text-base font-semibold text-[#18181B]">5-Dimension Fit Breakdown</h2>
                  <div className="space-y-4">
                    {job.evaluation.dimensions.map((dim, i) => (
                      <div key={i} className="space-y-1.5">
                        <div className="flex items-center justify-between text-sm">
                          <span className="font-medium text-[#18181B]">{dim.name}</span>
                          <span className="font-mono text-xs font-semibold tabular-nums text-[#18181B]">
                            {dim.score}/100
                          </span>
                        </div>
                        <div className="h-1.5 w-full bg-[#F1F5F9] rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              dim.score >= 75
                                ? 'bg-[#15803D]'
                                : dim.score >= 55
                                  ? 'bg-[#0F172A]'
                                  : 'bg-[#B45309]'
                            }`}
                            style={{ width: `${dim.score}%` }}
                          />
                        </div>
                        <p className="text-xs text-[#52525B] leading-relaxed">{dim.rationale}</p>
                      </div>
                    ))}
                  </div>
                </section>
              </div>

              {/* Strengths & Gaps */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-3">
                  <h3 className="text-sm font-semibold text-[#15803D]">Verified Strengths</h3>
                  <ul className="space-y-2 text-sm text-[#18181B] list-disc pl-4">
                    {job.evaluation.strengths.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </section>
                <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-3">
                  <h3 className="text-sm font-semibold text-[#B45309]">Honest Gaps & Watchouts</h3>
                  <ul className="space-y-2 text-sm text-[#18181B] list-disc pl-4">
                    {job.evaluation.gaps.map((g, i) => (
                      <li key={i}>{g}</li>
                    ))}
                  </ul>
                </section>
              </div>
            </div>
          )}

          {/* Notes & Job Posting Reference */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-[#18181B]">Company Contact, Notes &amp; Timeline</h2>
                <div className="flex items-center gap-2">
                  {!isLocked && (
                    <button
                      type="button"
                      disabled={findingContact}
                      onClick={() => void handleFindContact()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#18181B] bg-[#F8F9FA] border border-[#E4E4E7] rounded hover:bg-[#F1F5F9] disabled:opacity-50"
                    >
                      {findingContact ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Search className="w-3 h-3" />
                      )}
                      {findingContact ? 'Searching...' : 'Auto-Find Email & Phone'}
                    </button>
                  )}
                  {notesDirty && !isLocked && (
                    <button
                      type="button"
                      onClick={handleSaveNotes}
                      className="inline-flex items-center gap-1 px-3 py-1 text-xs font-medium text-white bg-[#0F172A] rounded hover:bg-[#1E293B]"
                    >
                      <Check className="w-3 h-3" />
                      Save
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-[#52525B]">
                    Company / Hiring Email (auto-fills Email To)
                  </label>
                  <input
                    type="email"
                    disabled={isLocked}
                    value={contactEmailDraft}
                    onChange={(e) => {
                      setContactEmailDraft(e.target.value);
                      setNotesDirty(true);
                    }}
                    placeholder="careers@company.com"
                    className="w-full px-3 py-1.5 text-sm font-mono bg-white border border-[#E4E4E7] rounded-md"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-[#52525B]">
                    Company Phone / WhatsApp (auto-fills WhatsApp)
                  </label>
                  <input
                    type="tel"
                    disabled={isLocked}
                    value={contactPhoneDraft}
                    onChange={(e) => {
                      setContactPhoneDraft(e.target.value);
                      setNotesDirty(true);
                    }}
                    placeholder="+91 98765 43210"
                    className="w-full px-3 py-1.5 text-sm font-mono bg-white border border-[#E4E4E7] rounded-md"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-[#52525B]">Hiring Contact Name (Optional)</label>
                  <input
                    type="text"
                    disabled={isLocked}
                    value={contactNameDraft}
                    onChange={(e) => {
                      setContactNameDraft(e.target.value);
                      setNotesDirty(true);
                    }}
                    placeholder="e.g. Priya Sharma, Talent Lead"
                    className="w-full px-3 py-1.5 text-sm bg-white border border-[#E4E4E7] rounded-md"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-[#52525B]">Applied Date</label>
                  <input
                    type="date"
                    disabled={isLocked}
                    value={appliedDateDraft}
                    onChange={(e) => {
                      setAppliedDateDraft(e.target.value);
                      setNotesDirty(true);
                    }}
                    className="w-full px-3 py-1.5 text-sm font-mono bg-white border border-[#E4E4E7] rounded-md"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[#52525B]">Recruiter Notes</label>
                <textarea
                  disabled={isLocked}
                  value={notesDraft}
                  onChange={(e) => {
                    setNotesDraft(e.target.value);
                    setNotesDirty(true);
                  }}
                  rows={3}
                  placeholder="Track referral contacts, recruiter screen takeaways, compensation expectations..."
                  className="w-full px-3 py-2 text-sm bg-[#F8F9FA] border border-[#E4E4E7] rounded-md focus:bg-white focus:border-[#0F172A]"
                />
              </div>
            </section>

            <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-[#18181B]">Posting Requirements</h2>
                <button
                  type="button"
                  onClick={() => setShowFullDesc((v) => !v)}
                  className="text-xs font-medium text-[#52525B] hover:text-[#18181B] underline underline-offset-2"
                >
                  {showFullDesc ? 'Hide Full Text' : 'Show Full Description'}
                </button>
              </div>
              {job.requirements.length > 0 && (
                <ul className="list-disc pl-4 space-y-1.5 text-sm text-[#18181B]">
                  {job.requirements.slice(0, 8).map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              )}
              {showFullDesc && (
                <div className="pt-3 border-t border-[#E4E4E7] text-xs text-[#52525B] whitespace-pre-wrap max-h-64 overflow-y-auto leading-relaxed">
                  {job.description}
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 2: DUAL-AGENT DRAFTER & REVIEWER STUDIO                          */}
      {/* ==================================================================== */}
      {activeTab === 'studio' && (
        <div className="no-print space-y-6">
          {!editablePkg ? (
            <div className="bg-white border border-[#E4E4E7] rounded-lg p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[#18181B]">
                  Stage 1: Launch the Drafter Agent
                </h2>
                <p className="text-sm text-[#52525B] max-w-xl">
                  Generates a tailored CV and focused Cover Letter grounded strictly in your master profile. Next,
                  spawn the independent Reviewer Agent to research {job.company} and check ATS coverage and
                  truthfulness.
                </p>
              </div>
              <button
                type="button"
                disabled={Boolean(busyStage) || isLocked}
                onClick={() => void runDrafter()}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <FileEdit className="w-4 h-4" />
                Generate Tailored Draft
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
              {/* LEFT 7 COLS: DRAFTER OUTPUT & INLINE EDITOR */}
              <div className="xl:col-span-7 space-y-5">
                <div className="bg-white border border-[#E4E4E7] rounded-lg p-5 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-[#18181B]">Drafter Document Editor</h2>
                    <p className="text-xs text-[#52525B] font-mono tabular-nums mt-0.5">
                      Revision #{editablePkg.revisionCount || 0} · Edit directly or apply Reviewer critiques
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {pkgDirty && !isLocked && (
                      <button
                        type="button"
                        disabled={Boolean(busyStage)}
                        onClick={saveManualDraftEdits}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#15803D] rounded-md hover:bg-[#166534]"
                      >
                        <Check className="w-3.5 h-3.5" />
                        Save Edits
                      </button>
                    )}
                    {!isLocked && (
                      <button
                        type="button"
                        disabled={Boolean(busyStage)}
                        onClick={() => void runDrafter()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Redraft
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveTab('print')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B]"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      PDF &amp; Share
                    </button>
                  </div>
                </div>

                {/* Tailored CV Editor */}
                <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-5">
                  <h3 className="text-sm font-semibold text-[#18181B] border-b border-[#E4E4E7] pb-2.5">
                    Tailored CV Content
                  </h3>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[#52525B]">Tailored Headline</label>
                    <input
                      type="text"
                      disabled={isLocked}
                      value={editablePkg.cv.headline}
                      onChange={(e) => {
                        setEditablePkg((prev) =>
                          prev ? { ...prev, cv: { ...prev.cv, headline: e.target.value } } : prev
                        );
                        setPkgDirty(true);
                      }}
                      className="w-full px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[#52525B]">Tailored Summary</label>
                    <textarea
                      disabled={isLocked}
                      value={editablePkg.cv.summary}
                      onChange={(e) => {
                        setEditablePkg((prev) =>
                          prev ? { ...prev, cv: { ...prev.cv, summary: e.target.value } } : prev
                        );
                        setPkgDirty(true);
                      }}
                      rows={3}
                      className="w-full px-3 py-2 text-sm bg-[#F8F9FA] border border-[#E4E4E7] rounded-md focus:bg-white"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[#52525B]">
                      Prioritized Skills (comma-separated)
                    </label>
                    <input
                      type="text"
                      disabled={isLocked}
                      value={editablePkg.cv.skills.join(', ')}
                      onChange={(e) => {
                        setEditablePkg((prev) =>
                          prev
                            ? {
                                ...prev,
                                cv: {
                                  ...prev.cv,
                                  skills: e.target.value
                                    .split(',')
                                    .map((s) => s.trim())
                                    .filter(Boolean),
                                },
                              }
                            : prev
                        );
                        setPkgDirty(true);
                      }}
                      className="w-full px-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md"
                    />
                  </div>

                  <div className="space-y-4">
                    <div className="text-xs font-medium text-[#52525B]">Tailored Experience Bullets</div>
                    {editablePkg.cv.experiences.map((exp, idx) => (
                      <div key={idx} className="space-y-2 border-t border-[#E4E4E7] pt-3 first:border-t-0 first:pt-0">
                        <div className="flex items-baseline justify-between gap-2 text-sm">
                          <span className="font-semibold text-[#18181B]">
                            {exp.role} · {exp.company}
                          </span>
                          <span className="text-xs font-mono text-[#71717A]">{exp.dates}</span>
                        </div>
                        <textarea
                          disabled={isLocked}
                          value={exp.bullets.join('\n')}
                          onChange={(e) => {
                            const nextBullets = e.target.value.split('\n');
                            setEditablePkg((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    cv: {
                                      ...prev.cv,
                                      experiences: prev.cv.experiences.map((item, i) =>
                                        i === idx ? { ...item, bullets: nextBullets } : item
                                      ),
                                    },
                                  }
                                : prev
                            );
                            setPkgDirty(true);
                          }}
                          rows={Math.max(3, exp.bullets.length)}
                          className="w-full px-3 py-2 text-sm bg-[#F8F9FA] border border-[#E4E4E7] rounded-md focus:bg-white"
                        />
                      </div>
                    ))}
                  </div>
                </section>

                {/* Tailored Cover Letter Editor */}
                <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-4">
                  <h3 className="text-sm font-semibold text-[#18181B] border-b border-[#E4E4E7] pb-2.5">
                    Tailored Cover Letter
                  </h3>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[#52525B]">Opening Paragraph</label>
                    <textarea
                      disabled={isLocked}
                      value={editablePkg.coverLetter.opening}
                      onChange={(e) => {
                        setEditablePkg((prev) =>
                          prev
                            ? {
                                ...prev,
                                coverLetter: { ...prev.coverLetter, opening: e.target.value },
                              }
                            : prev
                        );
                        setPkgDirty(true);
                      }}
                      rows={3}
                      className="w-full px-3 py-2 text-sm bg-[#F8F9FA] border border-[#E4E4E7] rounded-md focus:bg-white"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[#52525B]">
                      Body Paragraphs (separate with a blank line)
                    </label>
                    <textarea
                      disabled={isLocked}
                      value={editablePkg.coverLetter.bodyParagraphs.join('\n\n')}
                      onChange={(e) => {
                        setEditablePkg((prev) =>
                          prev
                            ? {
                                ...prev,
                                coverLetter: {
                                  ...prev.coverLetter,
                                  bodyParagraphs: e.target.value.split(/\n{2,}/),
                                },
                              }
                            : prev
                        );
                        setPkgDirty(true);
                      }}
                      rows={6}
                      className="w-full px-3 py-2 text-sm bg-[#F8F9FA] border border-[#E4E4E7] rounded-md focus:bg-white"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[#52525B]">Closing Paragraph</label>
                    <textarea
                      disabled={isLocked}
                      value={editablePkg.coverLetter.closing}
                      onChange={(e) => {
                        setEditablePkg((prev) =>
                          prev
                            ? {
                                ...prev,
                                coverLetter: { ...prev.coverLetter, closing: e.target.value },
                              }
                            : prev
                        );
                        setPkgDirty(true);
                      }}
                      rows={2}
                      className="w-full px-3 py-2 text-sm bg-[#F8F9FA] border border-[#E4E4E7] rounded-md focus:bg-white"
                    />
                  </div>
                </section>
              </div>

              {/* RIGHT 5 COLS: INDEPENDENT REVIEWER & COMPANY RESEARCH AGENT */}
              <div className="xl:col-span-5 space-y-5">
                <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold text-[#18181B]">Reviewer & ATS Agent</h2>
                      <p className="text-xs text-[#52525B] mt-0.5">
                        Independent pass: researches {job.company} live, checks ATS keywords, and catches exaggerated
                        claims.
                      </p>
                    </div>
                    {!isLocked && (
                      <button
                        type="button"
                        disabled={Boolean(busyStage)}
                        onClick={runReviewer}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <ShieldAlert className="w-3.5 h-3.5" />
                        {job.reviewAudit ? 'Re-Audit' : 'Run Audit'}
                      </button>
                    )}
                  </div>

                  {!job.reviewAudit ? (
                    <div className="pt-2 border-t border-[#E4E4E7] text-sm text-[#52525B] leading-relaxed">
                      Run the independent Reviewer Agent to verify every line against your master profile, check ATS
                      keyword alignment, and ground your cover letter in real company context.
                    </div>
                  ) : (
                    <div className="space-y-5 border-t border-[#E4E4E7] pt-5">
                      {/* Dual Scores */}
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <div className="text-xs text-[#52525B]">ATS Alignment</div>
                          <div className="text-2xl font-semibold font-mono tabular-nums text-[#18181B]">
                            {job.reviewAudit.atsScore}%
                          </div>
                        </div>
                        <div>
                          <div className="text-xs text-[#52525B]">Truthfulness Audit</div>
                          <div
                            className={`text-2xl font-semibold font-mono tabular-nums ${
                              job.reviewAudit.truthfulnessFlags.length === 0
                                ? 'text-[#15803D]'
                                : 'text-[#B45309]'
                            }`}
                          >
                            {job.reviewAudit.truthfulnessScore}%
                          </div>
                        </div>
                      </div>

                      <p className="text-sm text-[#18181B] leading-relaxed">{job.reviewAudit.overallVerdict}</p>

                      {/* Company Research Digest */}
                      <div className="space-y-2 border-t border-[#E4E4E7] pt-4">
                        <div className="text-xs font-semibold text-[#18181B]">
                          Live Company Research — {job.company}
                        </div>
                        <p className="text-xs text-[#52525B] leading-relaxed">
                          {job.reviewAudit.companySummary}
                        </p>
                        {job.reviewAudit.companySources?.length > 0 && (
                          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs pt-1">
                            {job.reviewAudit.companySources.slice(0, 4).map((src, i) => (
                              <a
                                key={i}
                                href={src.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[#52525B] hover:text-[#0F172A] underline underline-offset-2 truncate max-w-[200px]"
                              >
                                {src.title}
                              </a>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* ATS Keywords */}
                      <div className="space-y-2 border-t border-[#E4E4E7] pt-4">
                        <div className="text-xs font-semibold text-[#18181B]">ATS Keyword Check</div>
                        {job.reviewAudit.matchedKeywords.length > 0 && (
                          <div className="text-xs text-[#15803D] leading-relaxed">
                            <span className="font-medium">Matched: </span>
                            {job.reviewAudit.matchedKeywords.join(' · ')}
                          </div>
                        )}
                        {job.reviewAudit.missingKeywords.length > 0 && (
                          <div className="text-xs text-[#B45309] leading-relaxed">
                            <span className="font-medium">Missing (add only if true): </span>
                            {job.reviewAudit.missingKeywords.join(' · ')}
                          </div>
                        )}
                      </div>

                      {/* Truthfulness Flags */}
                      <div className="space-y-2 border-t border-[#E4E4E7] pt-4">
                        <div className="text-xs font-semibold text-[#18181B]">
                          Truthfulness Check ({job.reviewAudit.truthfulnessFlags.length} flags)
                        </div>
                        {job.reviewAudit.truthfulnessFlags.length === 0 ? (
                          <p className="text-xs text-[#15803D]">
                            No unsupported claims detected against your master profile.
                          </p>
                        ) : (
                          <div className="space-y-2.5">
                            {job.reviewAudit.truthfulnessFlags.map((flag, i) => (
                              <div key={i} className="p-3 bg-[#F8F9FA] border border-[#B91C1C]/30 rounded-md space-y-1">
                                <div className="flex items-center justify-between text-xs">
                                  <span className="font-medium text-[#18181B]">{flag.section}</span>
                                  <span className="font-mono uppercase text-[#B91C1C]">{flag.severity}</span>
                                </div>
                                <p className="text-xs text-[#52525B]">&ldquo;{flag.claim}&rdquo;</p>
                                <p className="text-xs text-[#B91C1C]">{flag.issue}</p>
                                <p className="text-xs text-[#18181B]">Fix: {flag.recommendation}</p>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Critique Items */}
                      {job.reviewAudit.critiqueItems.length > 0 && (
                        <div className="space-y-2.5 border-t border-[#E4E4E7] pt-4">
                          <div className="text-xs font-semibold text-[#18181B]">Prioritized Critiques</div>
                          <div className="divide-y divide-[#E4E4E7]">
                            {job.reviewAudit.critiqueItems.map((crit) => (
                              <div key={crit.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                                <div className="flex items-center justify-between text-xs">
                                  <span className="font-medium text-[#18181B] capitalize">{crit.target}</span>
                                  <span
                                    className={`font-mono uppercase ${
                                      crit.priority === 'high' ? 'text-[#B91C1C]' : 'text-[#52525B]'
                                    }`}
                                  >
                                    {crit.priority}
                                  </span>
                                </div>
                                <p className="text-xs text-[#52525B]">{crit.issue}</p>
                                <p className="text-xs text-[#18181B]">{crit.suggestedFix}</p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Revision Action */}
                      {!isLocked && (
                        <div className="space-y-2.5 border-t border-[#E4E4E7] pt-4">
                          <label className="block text-xs font-medium text-[#52525B]">
                            Optional Guidance for Revision Pass
                          </label>
                          <textarea
                            value={extraRevisionNotes}
                            onChange={(e) => setExtraRevisionNotes(e.target.value)}
                            rows={2}
                            placeholder="e.g. Emphasize my PyTorch latency project more in the cover letter..."
                            className="w-full px-3 py-2 text-xs bg-[#F8F9FA] border border-[#E4E4E7] rounded-md focus:bg-white"
                          />
                          <button
                            type="button"
                            disabled={Boolean(busyStage)}
                            onClick={runRevisions}
                            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            Apply Reviewer Revisions
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </section>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 3: PRINT-READY VECTOR PDF PREVIEW                                */}
      {/* ==================================================================== */}
      {activeTab === 'print' && (
        <div>
          {!editablePkg ? (
            <div className="no-print bg-white border border-[#E4E4E7] rounded-lg p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[#18181B]">No tailored documents yet</h2>
                <p className="text-sm text-[#52525B]">
                  Generate your tailored CV and cover letter first in the Drafter & Reviewer studio to unlock
                  print-ready PDF export.
                </p>
              </div>
              <button
                type="button"
                disabled={Boolean(busyStage) || isLocked}
                onClick={() => void runDrafter({ openPrintWithEmail: true })}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] whitespace-nowrap"
              >
                Generate Draft Now
              </button>
            </div>
          ) : (
            <PrintableDocumentSheet
              tailoredPackage={editablePkg}
              jobTitle={job.title}
              company={job.company}
              sourceUrl={job.sourceUrl}
              description={job.description}
              jobContactEmail={job.contactEmail || ''}
              jobContactPhone={job.contactPhone || ''}
              jobContactName={job.contactName || ''}
              candidateEmail={profile.email || ''}
              settings={settings}
              autoOpenEmail={pendingAutoOpenEmail}
              onAutoOpenConsumed={() => setPendingAutoOpenEmail(false)}
              onEmailSent={onEmailSent ? (toEmail) => onEmailSent(job, toEmail) : undefined}
              onSkipEmailToFollowUp={
                onSkipEmailToFollowUp ? () => onSkipEmailToFollowUp(job) : undefined
              }
              onSaveContact={
                isLocked
                  ? undefined
                  : (contact) => onUpdateOutcome(job, contact)
              }
            />
          )}
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 4: INTERVIEW PREP WORKBENCH                                      */}
      {/* ==================================================================== */}
      {activeTab === 'interview' && (
        <div className="no-print space-y-6">
          {!job.interviewPrep ? (
            <div className="bg-white border border-[#E4E4E7] rounded-lg p-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-[#18181B]">Generate Role-Specific Interview Prep</h2>
                <p className="text-sm text-[#52525B] max-w-xl">
                  Creates screening, technical, and STAR behavioral questions anchored directly in your real master
                  profile achievements plus strategic questions to ask {job.company}.
                </p>
              </div>
              <button
                type="button"
                disabled={Boolean(busyStage) || isLocked}
                onClick={runInterviewPrep}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <MessageSquare className="w-4 h-4" />
                Build Interview Pack
              </button>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="bg-white border border-[#E4E4E7] rounded-lg p-6 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div className="space-y-2">
                  <div className="flex items-center gap-3 text-xs text-[#52525B] font-mono tabular-nums">
                    <span>
                      Practiced {job.interviewPrep.practicedIds?.length || 0}/{job.interviewPrep.questions.length}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>Tailored for {job.company}</span>
                  </div>
                  <p className="text-sm text-[#18181B] leading-relaxed">{job.interviewPrep.companyBrief}</p>
                  {job.interviewPrep.focusAreas.length > 0 && (
                    <div className="text-xs text-[#52525B] pt-1">
                      <span className="font-medium text-[#18181B]">Likely Focus Areas: </span>
                      {job.interviewPrep.focusAreas.join(' · ')}
                    </div>
                  )}
                </div>
                {!isLocked && (
                  <button
                    type="button"
                    disabled={Boolean(busyStage)}
                    onClick={runInterviewPrep}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Regenerate
                  </button>
                )}
              </div>

              {/* Categorized Questions */}
              {(['screening', 'technical', 'behavioral'] as const).map((cat) => {
                const items = job.interviewPrep!.questions.filter((q) => q.category === cat);
                if (!items.length) return null;
                return (
                  <section key={cat} className="bg-white border border-[#E4E4E7] rounded-lg divide-y divide-[#E4E4E7]">
                    <div className="px-6 py-3.5 bg-[#F8F9FA] text-xs font-semibold text-[#18181B] capitalize">
                      {cat} Round Questions
                    </div>
                    {items.map((q) => {
                      const practiced = job.interviewPrep!.practicedIds?.includes(q.id);
                      const open = expandedQuestionId === q.id;
                      return (
                        <div key={q.id} className="p-5 space-y-3">
                          <div className="flex items-start justify-between gap-4">
                            <div className="flex items-start gap-3 flex-1">
                              <button
                                type="button"
                                disabled={isLocked}
                                onClick={() => void togglePracticed(q.id)}
                                aria-label="Toggle practiced"
                                className={`mt-0.5 shrink-0 ${
                                  practiced ? 'text-[#15803D]' : 'text-[#D4D4D8] hover:text-[#71717A]'
                                }`}
                              >
                                <CheckCircle2 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setExpandedQuestionId(open ? null : q.id)}
                                className="text-left flex-1 space-y-1"
                              >
                                <div className="text-sm font-medium text-[#18181B]">{q.question}</div>
                                <div className="text-xs text-[#71717A]">Story anchor: {q.storyAnchor}</div>
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={() => setExpandedQuestionId(open ? null : q.id)}
                              className="p-1 text-[#71717A] hover:text-[#18181B]"
                            >
                              {open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                            </button>
                          </div>

                          {open && (
                            <div className="pl-7 pt-2 border-t border-[#E4E4E7] space-y-2.5 text-sm">
                              <div>
                                <span className="text-xs font-medium text-[#52525B]">What they are evaluating: </span>
                                <span className="text-xs text-[#18181B]">{q.whyTheyAsk}</span>
                              </div>
                              <div className="text-sm text-[#18181B] leading-relaxed whitespace-pre-line">
                                {q.suggestedAnswerOutline}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </section>
                );
              })}

              {/* Questions to Ask */}
              {job.interviewPrep.questionsToAsk.length > 0 && (
                <section className="bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-3">
                  <h3 className="text-sm font-semibold text-[#18181B]">
                    High-Signal Questions to Ask the Interviewer
                  </h3>
                  <ul className="list-disc pl-4 space-y-2 text-sm text-[#18181B]">
                    {job.interviewPrep.questionsToAsk.map((q, i) => (
                      <li key={i}>{q}</li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
