import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Bot,
  Building2,
  CalendarClock,
  Check,
  CheckCheck,
  CheckCircle2,
  ExternalLink,
  FileSpreadsheet,
  KeyRound,
  ListChecks,
  Loader2,
  Mail,
  MessageCircle,
  OctagonX,
  Pause,
  Phone,
  PhoneCall,
  Play,
  Plus,
  Search,
  Send,
  ShieldAlert,
  SkipForward,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { getApplicationChannelStatus } from '../lib/consultancyHelper';
import { pipelineApi, type AgentSessionSnapshot } from '../lib/pipelineApi';
import {
  sanitizeSafeHttpUrl,
  type ApplicationStage,
  type CandidateProfile,
  type FitEvaluation,
  type FollowUpRecord,
  type JobApplication,
  type TailoredPackage,
  type WorkspaceSettings,
} from '../types/cadence';

interface QueueAndFollowUpViewProps {
  profile: CandidateProfile;
  profileReady: boolean;
  jobs: JobApplication[];
  settings: WorkspaceSettings;
  accountEmail?: string;
  queuedJobIds: string[];
  followUpRecords: Record<string, FollowUpRecord>;
  initialTab?: QueueTab | null;
  onClearInitialTab?: () => void;
  onOpenJob: (jobId: string) => void;
  onOpenJobForEmail?: (jobId: string) => void;
  onLaunchBrowserAgent?: (jobId?: string) => void;
  onAddToQueue: (jobIds: string[]) => Promise<void>;
  onRemoveFromQueue: (jobId: string) => Promise<void>;
  onClearQueue: () => Promise<void>;
  onUpdateFollowUpRecord: (jobId: string, patch: Partial<FollowUpRecord>) => Promise<void>;
  onMarkPortalApplied?: (
    job: JobApplication,
    options: {
      discoveredEmail?: string;
      discoveredPhone?: string;
      currentUrl?: string;
      skipEmail?: boolean;
      redirect?: 'email_studio' | 'followup' | 'none';
    }
  ) => Promise<void>;
  onMarkEmailSent?: (job: JobApplication, toEmail: string) => Promise<void>;
  onSaveEvaluation: (job: JobApplication, evaluation: FitEvaluation) => Promise<void>;
  onSaveTailoredPackage: (job: JobApplication, pkg: TailoredPackage, clearReview?: boolean) => Promise<void>;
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
  onGoDiscover: () => void;
}

export type QueueTab = 'queue' | 'followup';
type FollowUpFilter = 'all' | 'email_pending' | 'due' | 'phone';

type QueueRunState =
  | 'queued'
  | 'finding_contact'
  | 'evaluating'
  | 'drafting'
  | 'sending'
  | 'sent'
  | 'portal_applying'
  | 'portal_applied'
  | 'portal_agent_ready'
  | 'needs_email'
  | 'error';

interface QueueItemProgress {
  state: QueueRunState;
  detail: string;
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysSinceDate(dateStr?: string): number {
  if (!dateStr) return 0;
  const parsed = Date.parse(dateStr);
  if (Number.isNaN(parsed)) return 0;
  const diff = Date.now() - parsed;
  return Math.max(0, Math.floor(diff / (1000 * 60 * 60 * 24)));
}

function isFollowUpDue(job: JobApplication, rec?: FollowUpRecord): boolean {
  if (rec?.responded) return false;
  if (rec?.nextFollowUpDueAt) {
    return todayIso() >= rec.nextFollowUpDueAt;
  }
  // If applied 3+ days ago and never followed up, mark due; also allow immediate follow-up anytime
  return daysSinceDate(job.appliedDate) >= 3;
}

function cleanDialDigits(phone: string): string {
  return (phone || '').replace(/[^\d+]/g, '');
}

function buildWhatsAppFollowUpUrl(job: JobApplication, profile: CandidateProfile, companyPhone?: string): string {
  const name = profile.fullName || 'Candidate';
  const text = [
    `Hello ${job.company} Hiring Team,`,
    '',
    `This is ${name}. I recently applied for the ${job.title} role${job.appliedDate ? ` on ${job.appliedDate}` : ''} and wanted to briefly follow up on my application.`,
    '',
    `I remain very interested in contributing to ${job.company} and would be happy to connect for a quick conversation at your convenience.`,
    '',
    `Thank you,`,
    name,
    profile.phone ? `Phone: ${profile.phone}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const digits = (companyPhone || '').replace(/[^\d]/g, '');
  if (digits.length >= 10) {
    const normalized = digits.length === 10 ? `91${digits}` : digits;
    return `https://wa.me/${normalized}?text=${encodeURIComponent(text)}`;
  }
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

function ratingBadgeStyle(score: number): string {
  if (score >= 80) return 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]';
  if (score >= 65) return 'text-[#0F172A] bg-[#F1F5F9] border-[#CBD5E1]';
  if (score >= 0) return 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]';
  return 'text-[#71717A] bg-[#F8F9FA] border-[#E4E4E7]';
}

export function QueueAndFollowUpView({
  profile,
  profileReady,
  jobs,
  settings,
  accountEmail,
  queuedJobIds,
  followUpRecords,
  initialTab,
  onClearInitialTab,
  onOpenJob,
  onOpenJobForEmail,
  onLaunchBrowserAgent,
  onAddToQueue,
  onRemoveFromQueue,
  onClearQueue,
  onUpdateFollowUpRecord,
  onMarkPortalApplied,
  onMarkEmailSent,
  onSaveEvaluation,
  onSaveTailoredPackage,
  onUpdateOutcome,
  onGoDiscover,
}: QueueAndFollowUpViewProps) {
  const [activeTab, setActiveTab] = useState<QueueTab>(initialTab || 'queue');

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
      onClearInitialTab?.();
    }
  }, [initialTab, onClearInitialTab]);

  // Auto-apply queue state (Priority 1 Email + Priority 2 Autonomous Browser Agent)
  const [autoRunning, setAutoRunning] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const stopRef = useRef(false);
  const [attachCoverLetterPdf, setAttachCoverLetterPdf] = useState(true);
  const [runFitBeforeSend, setRunFitBeforeSend] = useState(true);
  const [autoRunPortalAgent, setAutoRunPortalAgent] = useState(true);
  const [autoApprovePortalSubmit, setAutoApprovePortalSubmit] = useState(true);
  const [progressMap, setProgressMap] = useState<Record<string, QueueItemProgress>>({});
  const [batchStatus, setBatchStatus] = useState<{ done: number; total: number; currentTitle: string } | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);

  // Live Inline Browser Agent state (active when Queue processes a Priority-2 portal-only role)
  const [liveAgentSession, setLiveAgentSession] = useState<AgentSessionSnapshot | null>(null);
  const [liveAgentJob, setLiveAgentJob] = useState<JobApplication | null>(null);
  const [agentSecretInput, setAgentSecretInput] = useState('');
  const [agentResumeHint, setAgentResumeHint] = useState('');
  const [agentInteracting, setAgentInteracting] = useState(false);
  const liveAgentSessionIdRef = useRef<string | null>(null);
  const skipCurrentPortalRef = useRef(false);
  const markCurrentAppliedRef = useRef(false);
  const liveViewportImgRef = useRef<HTMLImageElement | null>(null);

  // Inline contact edit state
  const [editingEmails, setEditingEmails] = useState<Record<string, string>>({});
  const [editingPhones, setEditingPhones] = useState<Record<string, string>>({});
  const [findingContactId, setFindingContactId] = useState<string | null>(null);

  // Follow-up session state
  const [followUpFilter, setFollowUpFilter] = useState<FollowUpFilter>('all');
  const [sendingFollowUpId, setSendingFollowUpId] = useState<string | null>(null);
  const [autoFollowUpRunning, setAutoFollowUpRunning] = useState(false);
  const stopFollowUpRef = useRef(false);
  const [reattachCvOnFollowUp, setReattachCvOnFollowUp] = useState(false);
  const [expandedCallScriptId, setExpandedCallScriptId] = useState<string | null>(null);
  const [callNotesDraft, setCallNotesDraft] = useState<Record<string, string>>({});
  const [exportingExcel, setExportingExcel] = useState(false);

  // Clean up any active inline queue browser session on unmount
  useEffect(() => {
    return () => {
      stopRef.current = true;
      const activeId = liveAgentSessionIdRef.current;
      if (activeId) {
        liveAgentSessionIdRef.current = null;
        void pipelineApi.closeAgentSession(activeId);
      }
    };
  }, []);

  async function handleExportExcel() {
    setExportingExcel(true);
    setBannerError(null);
    setBannerNotice(null);
    try {
      const filename = await pipelineApi.downloadApplicationsExcel({
        jobs,
        followUpRecords,
        candidateName: profile.fullName,
      });
      setBannerNotice(`Downloaded ${filename} with clickable portal links & follow-up status.`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Excel export failed.');
    } finally {
      setExportingExcel(false);
    }
  }

  const jobsById = useMemo(() => {
    const map = new Map<string, JobApplication>();
    for (const j of jobs) map.set(j.id, j);
    return map;
  }, [jobs]);

  const queuedJobs = useMemo(() => {
    const list: JobApplication[] = [];
    for (const id of queuedJobIds) {
      const job = jobsById.get(id);
      // Exclude already-applied and closed jobs so completed roles never stay stuck in Queue
      if (
        job &&
        job.stage !== 'applied' &&
        job.stage !== 'rejected' &&
        job.stage !== 'withdrawn' &&
        job.stage !== 'signed'
      ) {
        list.push(job);
      }
    }
    // Automatically rank queue hierarchy by Match Rating % descending
    return list.sort((a, b) => (b.fitScore ?? -1) - (a.fitScore ?? -1));
  }, [queuedJobIds, jobsById]);

  const unqueuedPrepJobs = useMemo(() => {
    const queuedSet = new Set(queuedJobIds);
    return jobs
      .filter((j) => ['saved', 'evaluated', 'tailored'].includes(j.stage) && !queuedSet.has(j.id))
      .sort((a, b) => (b.fitScore ?? -1) - (a.fitScore ?? -1));
  }, [jobs, queuedJobIds]);

  const appliedJobs = useMemo(() => {
    return jobs
      .filter((j) => j.stage === 'applied')
      .sort((a, b) => {
        const aPending = getApplicationChannelStatus(a, followUpRecords[a.id]).emailPending ? 1 : 0;
        const bPending = getApplicationChannelStatus(b, followUpRecords[b.id]).emailPending ? 1 : 0;
        if (bPending !== aPending) return bPending - aPending;
        const aDue = isFollowUpDue(a, followUpRecords[a.id]) ? 1 : 0;
        const bDue = isFollowUpDue(b, followUpRecords[b.id]) ? 1 : 0;
        if (bDue !== aDue) return bDue - aDue;
        return daysSinceDate(b.appliedDate) - daysSinceDate(a.appliedDate);
      });
  }, [jobs, followUpRecords]);

  const emailPendingCount = useMemo(
    () =>
      appliedJobs.filter((j) => getApplicationChannelStatus(j, followUpRecords[j.id]).emailPending)
        .length,
    [appliedJobs, followUpRecords]
  );

  const dueFollowUpCount = useMemo(
    () => appliedJobs.filter((j) => isFollowUpDue(j, followUpRecords[j.id])).length,
    [appliedJobs, followUpRecords]
  );

  const phoneAvailableCount = useMemo(
    () => appliedJobs.filter((j) => Boolean((editingPhones[j.id] ?? j.contactPhone ?? '').trim())).length,
    [appliedJobs, editingPhones]
  );

  const totalFollowUpsLogged = useMemo(
    () =>
      appliedJobs.reduce((acc, j) => acc + (followUpRecords[j.id]?.followUpCount || 0), 0),
    [appliedJobs, followUpRecords]
  );

  const visibleFollowUpJobs = useMemo(() => {
    return appliedJobs.filter((job) => {
      if (followUpFilter === 'email_pending') {
        return getApplicationChannelStatus(job, followUpRecords[job.id]).emailPending;
      }
      if (followUpFilter === 'due') return isFollowUpDue(job, followUpRecords[job.id]);
      if (followUpFilter === 'phone') {
        return Boolean((editingPhones[job.id] ?? job.contactPhone ?? '').trim());
      }
      return true;
    });
  }, [appliedJobs, followUpFilter, followUpRecords, editingPhones]);

  function setItemProgress(jobId: string, state: QueueRunState, detail: string) {
    setProgressMap((prev) => ({
      ...prev,
      [jobId]: { state, detail },
    }));
  }

  async function handleSaveInlineContact(job: JobApplication) {
    const nextEmail = (editingEmails[job.id] ?? job.contactEmail ?? '').trim();
    const nextPhone = (editingPhones[job.id] ?? job.contactPhone ?? '').trim();
    if (nextEmail === (job.contactEmail || '') && nextPhone === (job.contactPhone || '')) return;
    await onUpdateOutcome(job, {
      contactEmail: nextEmail,
      contactPhone: nextPhone,
    });
  }

  async function handleFindContact(job: JobApplication) {
    setFindingContactId(job.id);
    setBannerError(null);
    try {
      const { data } = await pipelineApi.findContact({
        company: job.company,
        title: job.title,
        sourceUrl: job.sourceUrl,
        description: job.description,
        location: job.location,
      });
      const nextEmail = data.contactEmail || job.contactEmail || '';
      const nextPhone = data.contactPhone || job.contactPhone || '';
      const nextName = data.contactName || job.contactName || '';
      setEditingEmails((prev) => ({ ...prev, [job.id]: nextEmail }));
      setEditingPhones((prev) => ({ ...prev, [job.id]: nextPhone }));
      await onUpdateOutcome(job, {
        contactEmail: nextEmail,
        contactPhone: nextPhone,
        contactName: nextName,
      });
      if (nextEmail || nextPhone) {
        const foundParts = [
          nextEmail ? `Email: ${nextEmail}` : '',
          nextPhone ? `Phone: ${nextPhone}` : '',
        ].filter(Boolean);
        setBannerNotice(`Extracted HR contact for ${job.company}: ${foundParts.join(' · ')}.`);
      } else {
        setBannerNotice(
          `No public HR email or phone found for ${job.company}. Use Portal Apply or follow up via WhatsApp / direct portal messaging.`
        );
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Contact lookup failed.');
    } finally {
      setFindingContactId(null);
    }
  }

  // Inline live browser interaction handlers (for 1-time OTP/CAPTCHA/approval during Queue Agent runs)
  async function handleLiveViewportClick(e: React.MouseEvent<HTMLImageElement>) {
    const active = liveAgentSession;
    const img = liveViewportImgRef.current;
    if (!active || !img || agentInteracting) return;

    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const relX = (e.clientX - rect.left) / rect.width;
    const relY = (e.clientY - rect.top) / rect.height;
    const x = Math.round(relX * (active.viewport?.width || 1280));
    const y = Math.round(relY * (active.viewport?.height || 800));

    setAgentInteracting(true);
    try {
      const { data } = await pipelineApi.interactAgentSession(active.sessionId, { type: 'click', x, y });
      setLiveAgentSession(data);
    } catch {
      // ignore transient click errors during navigation
    } finally {
      setAgentInteracting(false);
    }
  }

  async function handleLiveSendSecret(pressEnter: boolean) {
    const active = liveAgentSession;
    if (!active || !agentSecretInput.trim() || agentInteracting) return;
    setAgentInteracting(true);
    try {
      const { data } = await pipelineApi.interactAgentSession(active.sessionId, {
        type: 'type',
        text: agentSecretInput,
        pressEnter,
        sensitive: true,
      });
      setLiveAgentSession(data);
      setAgentSecretInput('');
    } catch {
      // ignore
    } finally {
      setAgentInteracting(false);
    }
  }

  async function handleLiveApproveSubmit() {
    const active = liveAgentSession;
    if (!active || agentInteracting) return;
    setAgentInteracting(true);
    try {
      const { data } = await pipelineApi.approveAgentSession(active.sessionId);
      setLiveAgentSession(data);
    } catch {
      // ignore
    } finally {
      setAgentInteracting(false);
    }
  }

  async function handleLiveResume() {
    const active = liveAgentSession;
    if (!active || agentInteracting) return;
    setAgentInteracting(true);
    try {
      const { data } = await pipelineApi.resumeAgentSession(active.sessionId, agentResumeHint.trim() || undefined);
      setLiveAgentSession(data);
      setAgentResumeHint('');
    } catch {
      // ignore
    } finally {
      setAgentInteracting(false);
    }
  }

  function handleSkipCurrentPortal() {
    skipCurrentPortalRef.current = true;
  }

  function handleMarkCurrentPortalApplied() {
    markCurrentAppliedRef.current = true;
  }

  async function handleForceStopAll() {
    stopRef.current = true;
    setStopRequested(true);
    const activeId = liveAgentSessionIdRef.current;
    try {
      await pipelineApi.forceStopAgent(activeId || undefined);
    } catch {
      // best effort kill
    }
    if (activeId) {
      liveAgentSessionIdRef.current = null;
      await pipelineApi.closeAgentSession(activeId);
    }
    setLiveAgentSession(null);
    setLiveAgentJob(null);
  }

  // Run Priority-2 Autonomous Browser Agent for a single queued job and wait for completion
  async function runLivePortalAgentForJob(
    job: JobApplication,
    safePortalUrl: string,
    pkgToUse: TailoredPackage
  ): Promise<{
    outcome: 'applied' | 'skipped' | 'stopped' | 'error';
    detail: string;
    discoveredEmail?: string;
    discoveredPhone?: string;
  }> {
    skipCurrentPortalRef.current = false;
    markCurrentAppliedRef.current = false;
    setAgentSecretInput('');
    setAgentResumeHint('');

    setItemProgress(
      job.id,
      'portal_applying',
      'Priority 2: Launching autonomous Browser Agent directly on job portal...'
    );

    const { data: started } = await pipelineApi.startAgentSession({
      url: safePortalUrl,
      mode: 'job_apply',
      job,
      profile,
      tailoredPackage: pkgToUse,
      accountEmail: accountEmail || profile.email || '',
      autoApproveSubmit: autoApprovePortalSubmit,
    });

    const sessionId = started.sessionId;
    liveAgentSessionIdRef.current = sessionId;
    setLiveAgentSession(started);
    setLiveAgentJob(job);

    let lastStepCount = started.stepCount;
    let lastStatus = started.status;
    let lastProgressAt = Date.now();
    let discoveredEmail = started.discoveredEmail || '';
    let discoveredPhone = started.discoveredPhone || '';
    let savedDiscoveredContact = false;

    try {
      while (true) {
        if (stopRef.current) {
          await pipelineApi.stopAgentSession(sessionId).catch(() => undefined);
          return {
            outcome: 'stopped',
            detail: 'Stopped by user during portal application.',
            discoveredEmail,
            discoveredPhone,
          };
        }

        if (skipCurrentPortalRef.current) {
          await pipelineApi.stopAgentSession(sessionId).catch(() => undefined);
          return {
            outcome: 'skipped',
            detail: 'Skipped portal job — automatically moved to the next queued role.',
            discoveredEmail,
            discoveredPhone,
          };
        }

        if (markCurrentAppliedRef.current) {
          await pipelineApi.stopAgentSession(sessionId).catch(() => undefined);
          return {
            outcome: 'applied',
            detail: 'Confirmed applied on portal — follow-up scheduled.',
            discoveredEmail,
            discoveredPhone,
          };
        }

        await new Promise((resolve) => setTimeout(resolve, 750));

        let snap: AgentSessionSnapshot;
        try {
          snap = await pipelineApi.getAgentSession(sessionId);
        } catch (pollErr) {
          return {
            outcome: 'error',
            detail: pollErr instanceof Error ? pollErr.message : 'Lost connection to live browser session.',
            discoveredEmail,
            discoveredPhone,
          };
        }

        setLiveAgentSession(snap);

        if (snap.discoveredEmail) discoveredEmail = snap.discoveredEmail;
        if (snap.discoveredPhone) discoveredPhone = snap.discoveredPhone;

        if (!savedDiscoveredContact && (discoveredEmail || discoveredPhone)) {
          savedDiscoveredContact = true;
          if (discoveredEmail) {
            setEditingEmails((prev) => ({ ...prev, [job.id]: discoveredEmail }));
          }
          if (discoveredPhone) {
            setEditingPhones((prev) => ({ ...prev, [job.id]: discoveredPhone }));
          }
          void onUpdateOutcome(job, {
            contactEmail: discoveredEmail || job.contactEmail || '',
            contactPhone: discoveredPhone || job.contactPhone || '',
          });
        }

        if (snap.stepCount !== lastStepCount || snap.status !== lastStatus) {
          lastStepCount = snap.stepCount;
          lastStatus = snap.status;
          lastProgressAt = Date.now();
        }

        const latestStep = snap.steps[snap.steps.length - 1];
        if (snap.status === 'running') {
          setItemProgress(
            job.id,
            'portal_applying',
            `Priority 2 Agent (Step ${snap.stepCount}/${snap.maxSteps}): ${
              latestStep?.actionDetail || latestStep?.thought || 'Navigating & applying on portal...'
            }`
          );
        } else if (snap.status === 'awaiting_permission') {
          lastProgressAt = Date.now();
          setItemProgress(
            job.id,
            'portal_applying',
            `Ready to submit on portal — click "Approve & Submit" in the live preview above.`
          );
        } else if (snap.status === 'awaiting_human') {
          lastProgressAt = Date.now();
          setItemProgress(
            job.id,
            'portal_applying',
            snap.pendingAction?.message ||
              'Portal requested 1-time verification — interact in the live preview above, then click Resume.'
          );
        } else if (snap.status === 'completed') {
          return {
            outcome: 'applied',
            detail: snap.finalSummary || 'Applied autonomously via Browser Agent on portal.',
            discoveredEmail,
            discoveredPhone,
          };
        } else if (snap.status === 'error' || snap.status === 'stopped') {
          return {
            outcome: 'error',
            detail: snap.errorMessage || snap.finalSummary || 'Portal agent could not complete submission.',
            discoveredEmail,
            discoveredPhone,
          };
        }

        // Prevent hanging indefinitely if a portal freezes while running
        if (snap.status === 'running' && Date.now() - lastProgressAt > 95_000) {
          await pipelineApi.stopAgentSession(sessionId).catch(() => undefined);
          return {
            outcome: 'error',
            detail: 'Portal agent timed out on this page — automatically moved to the next queued role.',
            discoveredEmail,
            discoveredPhone,
          };
        }
      }
    } finally {
      liveAgentSessionIdRef.current = null;
      await pipelineApi.closeAgentSession(sessionId).catch(() => undefined);
      setLiveAgentSession(null);
      setLiveAgentJob(null);
    }
  }

  // Sequential One-by-One Hybrid Auto-Apply Engine (Priority 1 Email + Priority 2 Autonomous Browser Agent)
  async function handleStartAutoSend() {
    if (!profileReady) {
      setBannerError('Complete your Candidate Profile first so Auto-Apply can generate tailored CVs and cover letters.');
      return;
    }
    if (queuedJobs.length === 0) return;

    setBannerError(null);
    setBannerNotice(null);
    setAutoRunning(true);
    setStopRequested(false);
    stopRef.current = false;

    const batch = [...queuedJobs];
    let sentCount = 0;
    let portalAppliedCount = 0;
    let portalReadyCount = 0;
    let skippedNoEmail = 0;
    let failedCount = 0;

    setBatchStatus({ done: 0, total: batch.length, currentTitle: batch[0].title });

    for (let i = 0; i < batch.length; i++) {
      if (stopRef.current) {
        break;
      }

      const job = batch[i];
      setBatchStatus({
        done: i,
        total: batch.length,
        currentTitle: `${job.company} — ${job.title}`,
      });

      try {
        // 1. PRIORITY 1: Resolve Company HR Email & Phone if missing
        let targetEmail = (editingEmails[job.id] ?? job.contactEmail ?? '').trim();
        let targetPhone = (editingPhones[job.id] ?? job.contactPhone ?? '').trim();
        let targetName = (job.contactName || '').trim();

        if (!targetEmail) {
          setItemProgress(job.id, 'finding_contact', 'Priority 1: Checking direct company HR email & phone...');
          try {
            const { data: found } = await pipelineApi.findContact({
              company: job.company,
              title: job.title,
              sourceUrl: job.sourceUrl,
              description: job.description,
              location: job.location,
            });
            if (found.contactEmail) targetEmail = found.contactEmail.trim();
            if (!targetPhone && found.contactPhone) targetPhone = found.contactPhone.trim();
            if (!targetName && found.contactName) targetName = found.contactName.trim();

            if (targetEmail || targetPhone || targetName) {
              setEditingEmails((prev) => ({ ...prev, [job.id]: targetEmail }));
              setEditingPhones((prev) => ({ ...prev, [job.id]: targetPhone }));
              await onUpdateOutcome(job, {
                contactEmail: targetEmail,
                contactPhone: targetPhone,
                contactName: targetName,
              });
            }
          } catch {
            // continue to check if email resolved
          }
        }

        if (stopRef.current) break;

        const safePortalUrl = sanitizeSafeHttpUrl(job.sourceUrl);
        if (!targetEmail && !safePortalUrl) {
          skippedNoEmail += 1;
          setItemProgress(
            job.id,
            'needs_email',
            'No HR email or portal link found — enter an HR email inline.'
          );
          continue;
        }

        // 2. Fit Evaluation (if missing & enabled)
        let evaluationToUse: FitEvaluation | null | undefined = job.evaluation;
        if (!evaluationToUse && runFitBeforeSend) {
          setItemProgress(job.id, 'evaluating', 'Computing detailed CV fit evaluation...');
          try {
            const { data: evalRes } = await pipelineApi.evaluateFit(profile, job);
            evaluationToUse = evalRes;
            await onSaveEvaluation(job, evalRes);
          } catch {
            // Continue drafting even if optional fit evaluation fails transiently
          }
        }

        if (stopRef.current) break;

        // 3. Draft Tailored CV & Cover Letter (needed for BOTH Priority-1 Email & Priority-2 Portal Upload)
        let pkgToUse: TailoredPackage | null | undefined = job.tailoredPackage;
        if (!pkgToUse) {
          setItemProgress(job.id, 'drafting', 'Generating tailored CV PDF & cover letter...');
          const { data: drafted } = await pipelineApi.draftPackage(profile, job, evaluationToUse);
          pkgToUse = drafted;
          await onSaveTailoredPackage(job, drafted, false);
        }

        if (stopRef.current) break;

        // 4A. PRIORITY 2 AUTONOMOUS BROWSER AGENT: No HR Email -> Apply directly on portal, then advance to next!
        if (!targetEmail && safePortalUrl) {
          if (!autoRunPortalAgent) {
            portalReadyCount += 1;
            setItemProgress(
              job.id,
              'portal_agent_ready',
              'Priority 2: No HR email — Tailored CV PDF ready! Click "Agent Apply" to apply via Browser Agent.'
            );
            continue;
          }

          const portalResult = await runLivePortalAgentForJob(job, safePortalUrl, pkgToUse);

          if (portalResult.outcome === 'applied') {
            const resolvedEmail = (portalResult.discoveredEmail || targetEmail || '').trim();
            const resolvedPhone = (portalResult.discoveredPhone || targetPhone || '').trim();
            let alsoEmailed = false;

            // Step 2 follow-through: if the portal page revealed a verified HR email, immediately send CV + Cover Letter via SMTP too!
            if (resolvedEmail && !stopRef.current) {
              try {
                setItemProgress(
                  job.id,
                  'sending',
                  `Step 2: Portal applied ✓ — Sending CV & Cover Letter via SMTP to ${resolvedEmail}...`
                );
                const candidateName = pkgToUse.cv.fullName || profile.fullName || 'Candidate';
                const replyTo = settings.defaultReplyToEmail || profile.email || undefined;
                await pipelineApi.sendEmail({
                  to: resolvedEmail,
                  replyTo,
                  subject: `Application: ${job.title} — ${candidateName}`,
                  attachCv: true,
                  attachCoverLetter: attachCoverLetterPdf,
                  jobTitle: job.title,
                  company: job.company,
                  tailoredPackage: pkgToUse,
                });
                alsoEmailed = true;
              } catch {
                // Keep portal application marked applied even if SMTP email step fails
              }
            }

            if (onMarkPortalApplied) {
              await onMarkPortalApplied(job, {
                discoveredEmail: resolvedEmail,
                discoveredPhone: resolvedPhone,
                currentUrl: safePortalUrl,
                skipEmail: false,
                redirect: 'none',
              });
              if (alsoEmailed && onMarkEmailSent) {
                await onMarkEmailSent(job, resolvedEmail);
              }
            } else {
              const appliedOn = todayIso();
              await onUpdateOutcome(job, {
                stage: 'applied',
                appliedDate: appliedOn,
                contactEmail: resolvedEmail,
                contactPhone: resolvedPhone,
                contactName: targetName,
                notes: [job.notes, `[Portal Agent ${appliedOn}] ${portalResult.detail}`].filter(Boolean).join('\n'),
              });
              await onUpdateFollowUpRecord(job.id, {
                followUpCount: followUpRecords[job.id]?.followUpCount || 0,
                portalApplied: true,
                portalAppliedAt: appliedOn,
                emailSent: alsoEmailed,
                emailSentAt: alsoEmailed ? appliedOn : undefined,
                emailSkipped: false,
                nextFollowUpDueAt: addDaysIso(3),
                responded: false,
              });
              await onRemoveFromQueue(job.id);
            }

            portalAppliedCount += 1;
            setItemProgress(
              job.id,
              'portal_applied',
              alsoEmailed
                ? `Step 1 Portal ✓ & Step 2 Email sent to ${resolvedEmail} · Follow-up ${addDaysIso(3)}`
                : `Portal Applied ✓ (Email pending in Follow-Up Session) · Follow-up ${addDaysIso(3)}`
            );
          } else if (portalResult.outcome === 'skipped') {
            portalReadyCount += 1;
            setItemProgress(job.id, 'portal_agent_ready', portalResult.detail);
          } else if (portalResult.outcome === 'stopped') {
            setItemProgress(job.id, 'portal_agent_ready', portalResult.detail);
            break;
          } else {
            failedCount += 1;
            setItemProgress(job.id, 'error', portalResult.detail);
          }

          if (i < batch.length - 1 && !stopRef.current) {
            await new Promise((resolve) => setTimeout(resolve, 900));
          }
          continue;
        }

        // 4B. PRIORITY 1: Send Application Email with Tailored CV PDF (+ Cover Letter PDF)
        setItemProgress(job.id, 'sending', `Priority 1: Sending application email to ${targetEmail}...`);
        const candidateName = pkgToUse.cv.fullName || profile.fullName || 'Candidate';
        const replyTo = settings.defaultReplyToEmail || profile.email || undefined;
        await pipelineApi.sendEmail({
          to: targetEmail,
          replyTo,
          subject: `Application: ${job.title} — ${candidateName}`,
          attachCv: true,
          attachCoverLetter: attachCoverLetterPdf,
          jobTitle: job.title,
          company: job.company,
          tailoredPackage: pkgToUse,
        });

        // 5. Mark Applied, Schedule Follow-Up (+3 days), & Remove from Queue atomically
        if (onMarkEmailSent) {
          if (targetPhone || targetName) {
            await onUpdateOutcome(job, { contactPhone: targetPhone, contactName: targetName });
          }
          await onMarkEmailSent(job, targetEmail);
        } else {
          const appliedOn = todayIso();
          await onUpdateOutcome(job, {
            stage: 'applied',
            appliedDate: appliedOn,
            contactEmail: targetEmail,
            contactPhone: targetPhone,
            contactName: targetName,
          });
          await onUpdateFollowUpRecord(job.id, {
            followUpCount: followUpRecords[job.id]?.followUpCount || 0,
            emailSent: true,
            emailSentAt: appliedOn,
            emailSkipped: false,
            nextFollowUpDueAt: addDaysIso(3),
            responded: false,
          });
          await onRemoveFromQueue(job.id);
        }

        sentCount += 1;
        setItemProgress(job.id, 'sent', `Sent to ${targetEmail} · Follow-up scheduled for ${addDaysIso(3)}`);

        // Pacing delay before sending the next application
        if (i < batch.length - 1 && !stopRef.current) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      } catch (err) {
        failedCount += 1;
        const msg = err instanceof Error ? err.message : 'Auto-apply step failed.';
        setItemProgress(job.id, 'error', msg);
      }
    }

    setBatchStatus(null);
    setAutoRunning(false);
    setStopRequested(false);

    const summaryParts = [
      sentCount > 0 ? `${sentCount} sent via HR Email` : null,
      portalAppliedCount > 0 ? `${portalAppliedCount} applied on Job Portals via Browser Agent` : null,
      portalReadyCount > 0 ? `${portalReadyCount} skipped/ready for manual portal apply` : null,
      skippedNoEmail > 0 ? `${skippedNoEmail} need an HR email or portal link` : null,
      failedCount > 0 ? `${failedCount} encountered an error` : null,
      stopRef.current ? 'Stopped by user' : null,
    ].filter(Boolean);

    if (summaryParts.length > 0) {
      setBannerNotice(`Hybrid Auto-Apply finished: ${summaryParts.join(' · ')}.`);
    }
  }

  function handleStopAutoSend() {
    stopRef.current = true;
    setStopRequested(true);
  }

  async function handleSendSingleFollowUp(job: JobApplication) {
    const email = (editingEmails[job.id] ?? job.contactEmail ?? '').trim();
    if (!email) {
      setBannerError(`Enter a verified HR email for ${job.company} before sending a follow-up.`);
      return;
    }
    setSendingFollowUpId(job.id);
    setBannerError(null);
    setBannerNotice(null);

    try {
      await handleSaveInlineContact(job);
      const currentRec = followUpRecords[job.id];
      const nextCount = (currentRec?.followUpCount || 0) + 1;
      const contactLine = [profile.location, profile.email, profile.phone].filter(Boolean).join(' | ');

      await pipelineApi.sendFollowUpEmail({
        to: email,
        replyTo: settings.defaultReplyToEmail || profile.email || undefined,
        candidateName: profile.fullName || job.tailoredPackage?.cv?.fullName || 'Candidate',
        candidateHeadline: profile.headline || job.tailoredPackage?.cv?.headline || '',
        candidateContactLine: contactLine,
        candidatePhone: profile.phone || '',
        jobTitle: job.title,
        company: job.company,
        appliedDate: job.appliedDate || '',
        followUpNumber: nextCount,
        attachCv: reattachCvOnFollowUp && Boolean(job.tailoredPackage),
        tailoredPackage: reattachCvOnFollowUp ? job.tailoredPackage || null : null,
      });

      const nextDue = addDaysIso(4);
      await onUpdateFollowUpRecord(job.id, {
        followUpCount: nextCount,
        lastEmailFollowUpAt: todayIso(),
        nextFollowUpDueAt: nextDue,
      });

      setBannerNotice(`Follow-Up #${nextCount} sent to ${email} for ${job.company}. Next reminder: ${nextDue}.`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Follow-up email failed.');
    } finally {
      setSendingFollowUpId(null);
    }
  }

  async function handleAutoSendDueFollowUps() {
    const dueWithEmail = appliedJobs.filter((j) => {
      const hasEmail = Boolean((editingEmails[j.id] ?? j.contactEmail ?? '').trim());
      return hasEmail && isFollowUpDue(j, followUpRecords[j.id]);
    });
    if (dueWithEmail.length === 0) {
      setBannerNotice('No due follow-up emails with a verified HR email right now.');
      return;
    }

    setAutoFollowUpRunning(true);
    stopFollowUpRef.current = false;
    setBannerError(null);
    let sent = 0;

    for (let i = 0; i < dueWithEmail.length; i++) {
      if (stopFollowUpRef.current) break;
      const job = dueWithEmail[i];
      try {
        await handleSendSingleFollowUp(job);
        sent += 1;
        if (i < dueWithEmail.length - 1 && !stopFollowUpRef.current) {
          await new Promise((resolve) => setTimeout(resolve, 1100));
        }
      } catch {
        // continue with remaining follow-ups
      }
    }

    setAutoFollowUpRunning(false);
    setBannerNotice(`Automated Follow-Up session completed: ${sent} of ${dueWithEmail.length} follow-up emails sent.`);
  }

  async function handleLogCallFollowUp(job: JobApplication) {
    const rec = followUpRecords[job.id];
    const nextCount = (rec?.followUpCount || 0) + 1;
    const notesText = (callNotesDraft[job.id] ?? rec?.callNotes ?? '').trim();
    const nextDue = addDaysIso(4);
    await handleSaveInlineContact(job);
    await onUpdateFollowUpRecord(job.id, {
      followUpCount: nextCount,
      lastCallFollowUpAt: todayIso(),
      nextFollowUpDueAt: nextDue,
      callNotes: notesText,
    });
    setBannerNotice(`Call follow-up logged for ${job.company}. Next check-in scheduled for ${nextDue}.`);
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6 pb-16">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E4E4E7] pb-5">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[#18181B]">
            Auto-Apply Queue &amp; Follow-Up Session
          </h1>
          <p className="text-sm text-[#52525B]">
            Runs each queued role sequentially: sends HR email if available, or launches autonomous Browser Agent
            mode to apply directly on the job portal and automatically advance to the next role.
          </p>
        </div>

        <div className="flex items-center flex-wrap gap-2 self-start sm:self-auto">
          <button
            type="button"
            disabled={exportingExcel || jobs.length === 0}
            onClick={() => void handleExportExcel()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#15803D] bg-[#F0FDF4] border border-[#BBF7D0] rounded-md hover:bg-[#DCFCE7] disabled:opacity-50 whitespace-nowrap"
          >
            {exportingExcel ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5" />}
            {exportingExcel ? 'Exporting...' : 'Export Excel (.xlsx)'}
          </button>

          <div className="inline-flex items-center gap-1 p-1 bg-white border border-[#E4E4E7] rounded-md">
            <button
              type="button"
              onClick={() => setActiveTab('queue')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap tabular-nums ${
                activeTab === 'queue' ? 'bg-[#0F172A] text-white' : 'text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              <ListChecks className="w-3.5 h-3.5" />
              Auto-Apply Queue ({queuedJobs.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('followup')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap tabular-nums ${
                activeTab === 'followup' ? 'bg-[#0F172A] text-white' : 'text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              <CalendarClock className="w-3.5 h-3.5" />
              Follow-Up Session ({appliedJobs.length}
              {dueFollowUpCount > 0 ? ` · ${dueFollowUpCount} due` : ''})
            </button>
          </div>
        </div>
      </div>

      {bannerError && (
        <div className="p-3.5 bg-white border border-[#B91C1C]/30 rounded-md text-xs text-[#B91C1C] flex items-center justify-between gap-3">
          <span>{bannerError}</span>
          <button
            type="button"
            onClick={() => setBannerError(null)}
            className="text-[#71717A] hover:text-[#18181B] shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {bannerNotice && (
        <div className="p-3.5 bg-[#F0FDF4] border border-[#BBF7D0] rounded-md text-xs text-[#15803D] flex items-center justify-between gap-3">
          <span className="font-medium">{bannerNotice}</span>
          <button
            type="button"
            onClick={() => setBannerNotice(null)}
            className="text-[#15803D]/70 hover:text-[#15803D] shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 1: HYBRID AUTO-APPLY QUEUE (EMAIL + PORTAL AGENT ONE BY ONE)  */}
      {/* ================================================================= */}
      {activeTab === 'queue' && (
        <div className="space-y-5">
          {/* Queue Control Bar */}
          <div className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="text-sm font-semibold text-[#18181B]">
                  Hybrid Auto-Apply Engine (Priority 1: HR Email · Priority 2: Autonomous Portal Agent)
                </div>
                <p className="text-xs text-[#52525B]">
                  Processes each queued posting one by one: generates a tailored CV &amp; cover letter, sends the HR
                  email if available, or launches the live Browser Agent to apply on the portal and automatically move
                  to the next job.
                </p>
              </div>

              <div className="flex items-center flex-wrap gap-2 shrink-0">
                {unqueuedPrepJobs.length > 0 && !autoRunning && (
                  <button
                    type="button"
                    onClick={() => void onAddToQueue(unqueuedPrepJobs.map((j) => j.id))}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Queue Saved Roles ({unqueuedPrepJobs.length})
                  </button>
                )}

                {queuedJobs.length > 0 && !autoRunning && (
                  <button
                    type="button"
                    onClick={() => void onClearQueue()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#71717A] bg-white border border-[#E4E4E7] rounded-md hover:text-[#B91C1C] whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Clear
                  </button>
                )}

                {autoRunning ? (
                  <>
                    <button
                      type="button"
                      onClick={handleStopAutoSend}
                      disabled={stopRequested}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#B45309] rounded-md hover:bg-[#92400E] disabled:opacity-60 whitespace-nowrap"
                    >
                      <Pause className="w-3.5 h-3.5" />
                      {stopRequested ? 'Stopping...' : 'Stop Queue'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleForceStopAll()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#B91C1C] rounded-md hover:bg-[#991B1B] whitespace-nowrap"
                    >
                      <OctagonX className="w-3.5 h-3.5" />
                      Force Stop
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={queuedJobs.length === 0 || !profileReady}
                    onClick={() => void handleStartAutoSend()}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Start Auto-Apply ({queuedJobs.length})
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-3 border-t border-[#E4E4E7] text-xs text-[#52525B]">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoRunPortalAgent}
                  disabled={autoRunning}
                  onChange={(e) => setAutoRunPortalAgent(e.target.checked)}
                  className="rounded border-[#D4D4D8]"
                />
                <span className="font-medium text-[#18181B]">
                  Priority 2: Auto-run Browser Agent on job portals when no HR email exists
                </span>
              </label>
              {autoRunPortalAgent && (
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoApprovePortalSubmit}
                    disabled={autoRunning}
                    onChange={(e) => setAutoApprovePortalSubmit(e.target.checked)}
                    className="rounded border-[#D4D4D8]"
                  />
                  <span>Hands-free submit on portals &amp; move to next</span>
                </label>
              )}
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={attachCoverLetterPdf}
                  disabled={autoRunning}
                  onChange={(e) => setAttachCoverLetterPdf(e.target.checked)}
                  className="rounded border-[#D4D4D8]"
                />
                <span>Attach Cover Letter PDF</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={runFitBeforeSend}
                  disabled={autoRunning}
                  onChange={(e) => setRunFitBeforeSend(e.target.checked)}
                  className="rounded border-[#D4D4D8]"
                />
                <span>Run deep Fit Evaluation first</span>
              </label>
            </div>

            {batchStatus && (
              <div className="pt-2 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-2 font-medium text-[#0F172A]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Processing {Math.min(batchStatus.done + 1, batchStatus.total)} of {batchStatus.total}:{' '}
                    {batchStatus.currentTitle}
                  </span>
                  <span className="font-mono tabular-nums text-[#52525B]">
                    {Math.round(((batchStatus.done + 0.5) / Math.max(1, batchStatus.total)) * 100)}%
                  </span>
                </div>
                <div className="w-full h-1.5 bg-[#E4E4E7] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[#0F172A] transition-all duration-300"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(((batchStatus.done + 0.5) / Math.max(1, batchStatus.total)) * 100)
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* INLINE LIVE QUEUE BROWSER AGENT CONSOLE (appears automatically for Priority-2 portal jobs) */}
          {liveAgentSession && liveAgentJob && (
            <div className="bg-[#0F172A] text-white border border-[#1E293B] rounded-lg overflow-hidden shadow-sm">
              <div className="px-4 py-3 bg-[#1E293B] border-b border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Bot className="w-4 h-4 text-[#38BDF8] shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white truncate">
                      Live Queue Agent Mode: {liveAgentJob.company} — {liveAgentJob.title}
                    </div>
                    <div className="text-[11px] font-mono text-white/60 truncate">
                      Step {liveAgentSession.stepCount}/{liveAgentSession.maxSteps} ·{' '}
                      {liveAgentSession.currentUrl || liveAgentJob.sourceUrl}
                    </div>
                  </div>
                </div>

                <div className="flex items-center flex-wrap gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleMarkCurrentPortalApplied}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-[#15803D] rounded hover:bg-[#166534] whitespace-nowrap"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    Mark Applied &amp; Next
                  </button>
                  <button
                    type="button"
                    onClick={handleSkipCurrentPortal}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-white/10 border border-white/15 rounded hover:bg-white/20 whitespace-nowrap"
                  >
                    <SkipForward className="w-3.5 h-3.5" />
                    Skip &amp; Next
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleForceStopAll()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-[#B91C1C] rounded hover:bg-[#991B1B] whitespace-nowrap"
                  >
                    <OctagonX className="w-3.5 h-3.5" />
                    Force Stop
                  </button>
                </div>
              </div>

              {/* Action / Verification Banners inside Inline Agent */}
              {liveAgentSession.status === 'awaiting_permission' && (
                <div className="px-4 py-3 bg-[#1E3A8A] border-b border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-xs text-white">
                    <span className="font-semibold">Ready to Submit: </span>
                    {liveAgentSession.pendingAction?.message ||
                      'Review the filled portal form below and click Approve & Submit.'}
                  </div>
                  <button
                    type="button"
                    disabled={agentInteracting}
                    onClick={() => void handleLiveApproveSubmit()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-[#0F172A] bg-[#38BDF8] rounded hover:bg-[#7DD3FC] disabled:opacity-50 shrink-0"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Approve &amp; Submit Application
                  </button>
                </div>
              )}

              {liveAgentSession.status === 'awaiting_human' && (
                <div className="px-4 py-3 bg-[#78350F] border-b border-white/10 space-y-2.5">
                  <div className="flex items-start gap-2 text-xs text-[#FEF3C7]">
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-[#FBBF24]" />
                    <div>
                      <div className="font-semibold">1-Time Portal Verification Needed (Click Directly Below)</div>
                      <div className="text-[#FDE68A]/90">
                        {liveAgentSession.pendingAction?.message ||
                          'Complete the verification or OTP in the live browser preview below, then click Resume.'}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <div className="flex items-center gap-1.5 flex-1">
                      <KeyRound className="w-3.5 h-3.5 text-[#FBBF24] shrink-0" />
                      <input
                        type="password"
                        value={agentSecretInput}
                        onChange={(e) => setAgentSecretInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleLiveSendSecret(true);
                          }
                        }}
                        placeholder="Type OTP or password into focused field..."
                        className="w-full px-2.5 py-1.5 text-xs bg-[#0F172A] text-white border border-white/20 rounded focus:border-[#38BDF8]"
                      />
                      <button
                        type="button"
                        disabled={!agentSecretInput.trim() || agentInteracting}
                        onClick={() => void handleLiveSendSecret(true)}
                        className="px-2.5 py-1.5 text-xs font-medium bg-white/15 text-white rounded hover:bg-white/25 disabled:opacity-40 whitespace-nowrap"
                      >
                        Send
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5 flex-1">
                      <input
                        type="text"
                        value={agentResumeHint}
                        onChange={(e) => setAgentResumeHint(e.target.value)}
                        placeholder="Optional instruction (e.g. Click Submit now)"
                        className="w-full px-2.5 py-1.5 text-xs bg-[#0F172A] text-white border border-white/20 rounded focus:border-[#38BDF8]"
                      />
                      <button
                        type="button"
                        disabled={agentInteracting}
                        onClick={() => void handleLiveResume()}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-[#0F172A] bg-[#38BDF8] rounded hover:bg-[#7DD3FC] disabled:opacity-50 whitespace-nowrap"
                      >
                        <Play className="w-3 h-3" />
                        Resume
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-0">
                <div className="lg:col-span-2 bg-black relative flex items-center justify-center min-h-[260px]">
                  {liveAgentSession.screenshotDataUrl ? (
                    <img
                      ref={liveViewportImgRef}
                      src={liveAgentSession.screenshotDataUrl}
                      alt={`Live portal view for ${liveAgentJob.company}`}
                      onClick={(e) => void handleLiveViewportClick(e)}
                      className="w-full h-auto max-h-[420px] object-contain cursor-crosshair select-none"
                    />
                  ) : (
                    <div className="p-8 text-xs text-white/60 flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Loading live Chromium viewport...
                    </div>
                  )}
                </div>

                <div className="p-3.5 bg-[#0B1220] border-t lg:border-t-0 lg:border-l border-white/10 space-y-2.5 max-h-[420px] overflow-y-auto">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-white/50">
                    Autonomous Agent Trace
                  </div>
                  <div className="space-y-2">
                    {liveAgentSession.steps.slice(-6).map((step) => (
                      <div
                        key={step.id}
                        className="p-2 rounded bg-white/5 border border-white/10 text-[11px] space-y-0.5"
                      >
                        <div className="flex items-center justify-between text-white/50 font-mono">
                          <span>Step {step.step}</span>
                          <span>{step.actionType}</span>
                        </div>
                        <div className="text-white/90 leading-snug">{step.actionDetail || step.thought}</div>
                      </div>
                    ))}
                    {liveAgentSession.steps.length === 0 && (
                      <div className="text-xs text-white/50">Initializing portal session &amp; auto-login...</div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Empty Queue State */}
          {queuedJobs.length === 0 ? (
            <div className="bg-white border border-[#E4E4E7] rounded-lg p-10 text-center space-y-4">
              <div className="text-base font-semibold text-[#18181B]">Your Auto-Apply Queue is empty</div>
              <p className="text-xs text-[#52525B] max-w-md mx-auto leading-relaxed">
                Search for Kolkata or remote roles in Discover &amp; Intake and click &ldquo;Add to Queue&rdquo; or
                &ldquo;Queue All&rdquo;, or queue your saved roles above. Every posting is automatically ranked by CV
                match percentage.
              </p>
              <div className="flex items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={onGoDiscover}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B]"
                >
                  <Search className="w-3.5 h-3.5" />
                  Go to Discover &amp; Intake
                </button>
                {unqueuedPrepJobs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void onAddToQueue(unqueuedPrepJobs.map((j) => j.id))}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Queue {unqueuedPrepJobs.length} Saved Role{unqueuedPrepJobs.length > 1 ? 's' : ''}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="bg-white border border-[#E4E4E7] rounded-lg divide-y divide-[#E4E4E7]">
              {queuedJobs.map((job, idx) => {
                const prog = progressMap[job.id];
                const safeUrl = sanitizeSafeHttpUrl(job.sourceUrl);
                const emailVal = editingEmails[job.id] ?? job.contactEmail ?? '';
                const phoneVal = editingPhones[job.id] ?? job.contactPhone ?? '';
                const isFinding = findingContactId === job.id;
                const isActive =
                  prog &&
                  ['finding_contact', 'evaluating', 'drafting', 'sending', 'portal_applying'].includes(prog.state);

                return (
                  <div key={job.id} className="p-5 space-y-3">
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                      <div className="space-y-1.5 flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-xs font-semibold text-[#71717A] tabular-nums">
                            #{idx + 1}
                          </span>
                          <span
                            className={`inline-flex items-center px-2 py-0.5 text-xs font-mono font-semibold border rounded tabular-nums ${ratingBadgeStyle(
                              job.fitScore
                            )}`}
                          >
                            {job.fitScore >= 0 ? `${job.fitScore}% Match` : 'Pending %'}
                          </span>
                          <h3 className="text-sm font-semibold text-[#18181B]">{job.title}</h3>
                          {job.tailoredPackage && (
                            <span className="text-[11px] font-medium text-[#15803D]">· CV Ready</span>
                          )}
                          {!emailVal.trim() && safeUrl && (
                            <span className="text-[11px] font-medium text-[#1D4ED8]">
                              · Auto-Portal Agent Route
                            </span>
                          )}
                        </div>

                        <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-xs text-[#52525B]">
                          <span className="font-medium text-[#18181B]">{job.company}</span>
                          <span aria-hidden="true">·</span>
                          <span>{job.location}</span>
                          <span aria-hidden="true">·</span>
                          <span>{job.workMode}</span>
                          {job.compensation && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{job.compensation}</span>
                            </>
                          )}
                        </div>

                        {/* Inline HR Email & Calling Number */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 max-w-2xl">
                          <div className="flex items-center gap-1.5">
                            <Mail className="w-3.5 h-3.5 text-[#71717A] shrink-0" />
                            <input
                              type="email"
                              value={emailVal}
                              disabled={autoRunning}
                              onChange={(e) =>
                                setEditingEmails((prev) => ({ ...prev, [job.id]: e.target.value }))
                              }
                              onBlur={() => void handleSaveInlineContact(job)}
                              placeholder="Company HR email (empty → auto Browser Agent)"
                              className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#F8F9FA] border border-[#E4E4E7] rounded focus:bg-white focus:border-[#0F172A]"
                            />
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Phone className="w-3.5 h-3.5 text-[#71717A] shrink-0" />
                            <input
                              type="text"
                              value={phoneVal}
                              disabled={autoRunning}
                              onChange={(e) =>
                                setEditingPhones((prev) => ({ ...prev, [job.id]: e.target.value }))
                              }
                              onBlur={() => void handleSaveInlineContact(job)}
                              placeholder="Company calling phone (optional)"
                              className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#F8F9FA] border border-[#E4E4E7] rounded focus:bg-white focus:border-[#0F172A]"
                            />
                          </div>
                        </div>

                        {prog && (
                          <div
                            className={`text-xs pt-1 flex items-center gap-1.5 font-medium ${
                              prog.state === 'sent' || prog.state === 'portal_applied'
                                ? 'text-[#15803D]'
                                : prog.state === 'portal_applying' || prog.state === 'portal_agent_ready'
                                  ? 'text-[#1D4ED8]'
                                  : prog.state === 'error'
                                    ? 'text-[#B91C1C]'
                                    : prog.state === 'needs_email'
                                      ? 'text-[#B45309]'
                                      : 'text-[#0F172A]'
                            }`}
                          >
                            {isActive && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
                            {(prog.state === 'sent' || prog.state === 'portal_applied') && (
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            )}
                            {prog.state === 'portal_agent_ready' && <Bot className="w-3.5 h-3.5 shrink-0" />}
                            <span>{prog.detail}</span>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center flex-wrap gap-2 shrink-0">
                        {safeUrl && onLaunchBrowserAgent && (
                          <button
                            type="button"
                            disabled={autoRunning}
                            onClick={() => onLaunchBrowserAgent(job.id)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap disabled:opacity-50 ${
                              !emailVal.trim()
                                ? 'text-white bg-[#1D4ED8] hover:bg-[#1E40AF]'
                                : 'text-[#18181B] bg-white border border-[#E4E4E7] hover:bg-[#F8F9FA]'
                            }`}
                          >
                            <Bot className="w-3.5 h-3.5" />
                            Agent Apply
                          </button>
                        )}

                        {safeUrl && (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] whitespace-nowrap"
                          >
                            View Portal
                            <ExternalLink className="w-3 h-3 text-[#71717A]" />
                          </a>
                        )}

                        <button
                          type="button"
                          disabled={autoRunning || isFinding}
                          onClick={() => void handleFindContact(job)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-50 whitespace-nowrap"
                        >
                          {isFinding ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Sparkles className="w-3 h-3" />
                          )}
                          Find HR Email
                        </button>

                        <button
                          type="button"
                          onClick={() => onOpenJob(job.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] whitespace-nowrap"
                        >
                          Studio
                          <ArrowRight className="w-3 h-3" />
                        </button>

                        <button
                          type="button"
                          disabled={autoRunning}
                          aria-label={`Remove ${job.title} from queue`}
                          onClick={() => void onRemoveFromQueue(job.id)}
                          className="p-1.5 text-[#71717A] hover:text-[#B91C1C] disabled:opacity-40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: STRATEGIC FOLLOW-UP SESSION (EMAIL + CALL + WHATSAPP)      */}
      {/* ================================================================= */}
      {activeTab === 'followup' && (
        <div className="space-y-5">
          {/* Follow-Up Metrics Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { label: 'Awaiting Response', value: appliedJobs.length },
              { label: 'Step 2 Email Pending', value: emailPendingCount },
              { label: 'Due for Follow-Up', value: dueFollowUpCount },
              { label: 'Follow-Ups Logged', value: totalFollowUpsLogged },
            ].map((stat) => (
              <div key={stat.label} className="bg-white border border-[#E4E4E7] rounded-lg p-4">
                <div className="text-xs text-[#52525B]">{stat.label}</div>
                <div className="text-2xl font-semibold text-[#18181B] font-mono tabular-nums mt-1">
                  {stat.value}
                </div>
              </div>
            ))}
          </div>

          {/* Follow-Up Controls */}
          <div className="bg-white border border-[#E4E4E7] rounded-lg p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-2">
              <div className="flex items-center flex-wrap gap-1.5">
                {(
                  [
                    { id: 'all', label: `All Sent (${appliedJobs.length})` },
                    { id: 'email_pending', label: `Email Pending (${emailPendingCount})` },
                    { id: 'due', label: `Due Now (${dueFollowUpCount})` },
                    { id: 'phone', label: `Has Phone (${phoneAvailableCount})` },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFollowUpFilter(item.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                      followUpFilter === item.id
                        ? 'bg-[#0F172A] text-white border-[#0F172A]'
                        : 'bg-white text-[#52525B] border-[#E4E4E7] hover:text-[#18181B]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-[#52525B] cursor-pointer">
                <input
                  type="checkbox"
                  checked={reattachCvOnFollowUp}
                  onChange={(e) => setReattachCvOnFollowUp(e.target.checked)}
                  className="rounded border-[#D4D4D8]"
                />
                <span>Re-attach tailored CV PDF in follow-up emails (compact Android-friendly layout)</span>
              </label>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {autoFollowUpRunning ? (
                <button
                  type="button"
                  onClick={() => {
                    stopFollowUpRef.current = true;
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#B91C1C] rounded-md hover:bg-[#991B1B] whitespace-nowrap"
                >
                  <Pause className="w-3.5 h-3.5" />
                  Stop Follow-Ups
                </button>
              ) : (
                <button
                  type="button"
                  disabled={dueFollowUpCount === 0}
                  onClick={() => void handleAutoSendDueFollowUps()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  Auto-Send Due Follow-Ups ({dueFollowUpCount})
                </button>
              )}
            </div>
          </div>

          {visibleFollowUpJobs.length === 0 ? (
            <div className="bg-white border border-[#E4E4E7] rounded-lg p-10 text-center space-y-3">
              <div className="text-base font-semibold text-[#18181B]">
                {appliedJobs.length === 0
                  ? 'No sent applications awaiting follow-up yet'
                  : 'No applications match this follow-up filter'}
              </div>
              <p className="text-xs text-[#52525B] max-w-md mx-auto">
                Once you apply via the Browser Agent, Auto-Apply Queue, or Application Studio, roles appear here
                automatically with Step-2 email completion, HR contact extraction, Call, and WhatsApp follow-up tools.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {visibleFollowUpJobs.map((job) => {
                const rec = followUpRecords[job.id];
                const channel = getApplicationChannelStatus(job, rec);
                const due = isFollowUpDue(job, rec);
                const daysAgo = daysSinceDate(job.appliedDate);
                const safeUrl = sanitizeSafeHttpUrl(job.sourceUrl);
                const emailVal = editingEmails[job.id] ?? job.contactEmail ?? '';
                const phoneVal = editingPhones[job.id] ?? job.contactPhone ?? '';
                const hasEmail = Boolean(emailVal.trim());
                const dialDigits = cleanDialDigits(phoneVal);
                const isSending = sendingFollowUpId === job.id;
                const isFinding = findingContactId === job.id;
                const scriptOpen = expandedCallScriptId === job.id;
                const callNotesVal = callNotesDraft[job.id] ?? rec?.callNotes ?? '';

                return (
                  <div key={job.id} className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                      <div className="space-y-1.5 flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-sm font-semibold text-[#18181B]">{job.title}</h3>
                          {channel.portalApplied && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-[#15803D] bg-[#F0FDF4] border border-[#BBF7D0] rounded">
                              <CheckCircle2 className="w-3 h-3" />
                              Portal Applied
                            </span>
                          )}
                          {channel.emailSent && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-[#15803D] bg-[#F0FDF4] border border-[#BBF7D0] rounded">
                              <Mail className="w-3 h-3" />
                              Email Sent
                            </span>
                          )}
                          {channel.emailPending && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-[#B45309] bg-[#FFFBEB] border border-[#FDE68A] rounded">
                              <Mail className="w-3 h-3" />
                              Email Pending
                            </span>
                          )}
                          {channel.emailSkipped && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-[#52525B] bg-[#F4F4F5] border border-[#E4E4E7] rounded">
                              Email Skipped · Call / WhatsApp
                            </span>
                          )}
                          {channel.isConsultancy && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-[#4338CA] bg-[#EEF2FF] border border-[#C7D2FE] rounded">
                              <Building2 className="w-3 h-3" />
                              Consulting / Staffing Agency
                            </span>
                          )}
                          <span
                            className={`inline-flex items-center px-2 py-0.5 text-[11px] font-medium border rounded ${
                              due
                                ? 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]'
                                : 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]'
                            }`}
                          >
                            {due
                              ? 'Follow-Up Due'
                              : rec?.nextFollowUpDueAt
                                ? `Next Check-In: ${rec.nextFollowUpDueAt}`
                                : 'Recently Applied'}
                          </span>
                          {job.fitScore >= 0 && (
                            <span className="text-xs font-mono text-[#52525B] tabular-nums">
                              {job.fitScore}% Match
                            </span>
                          )}
                        </div>

                        <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-xs text-[#52525B]">
                          <span className="font-medium text-[#18181B]">{job.company}</span>
                          <span aria-hidden="true">·</span>
                          <span>{job.location}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            Applied {job.appliedDate || 'Recently'}
                            {job.appliedDate ? ` (${daysAgo}d ago)` : ''}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Follow-ups: <strong>{rec?.followUpCount || 0}</strong>
                          </span>
                          {rec?.lastEmailFollowUpAt && (
                            <span>(Last mail {rec.lastEmailFollowUpAt})</span>
                          )}
                          {rec?.lastCallFollowUpAt && (
                            <span>(Last call {rec.lastCallFollowUpAt})</span>
                          )}
                        </div>

                        {/* Recruitment Consultancy & No-Email Call/WhatsApp Guidance Banner */}
                        {(channel.emailPending || channel.isConsultancy || !hasEmail) && (
                          <div className="mt-2 p-3 bg-[#F8F9FA] border border-[#E4E4E7] rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                            <div className="space-y-0.5 text-[#3F3F46]">
                              {channel.emailPending ? (
                                hasEmail ? (
                                  <p>
                                    <strong>Step 2 Ready:</strong> Portal application is done and HR email{' '}
                                    <span className="font-mono text-[#18181B]">{emailVal}</span> is ready. Send your
                                    tailored CV &amp; cover letter via SMTP or skip email.
                                  </p>
                                ) : (
                                  <p>
                                    <strong>No HR email on file yet:</strong> Click <strong>Extract HR Email &amp; Phone</strong>{' '}
                                    to scan {job.company}&apos;s site, or skip email and follow up directly via{' '}
                                    <strong>Call</strong> or <strong>WhatsApp</strong>.
                                  </p>
                                )
                              ) : !hasEmail ? (
                                <p>
                                  <strong>No HR email available:</strong> Best next step is a direct{' '}
                                  <strong>Phone Call</strong> or <strong>WhatsApp Message</strong> using the quick
                                  actions below.
                                </p>
                              ) : null}
                              {channel.isConsultancy && (
                                <p className="text-[#4338CA]">
                                  <strong>Staffing / Consulting Firm:</strong> Recruiters at consultancies like{' '}
                                  {job.company} respond fastest to a direct CV email plus a quick Call or WhatsApp ping.
                                </p>
                              )}
                            </div>
                            <div className="flex items-center flex-wrap gap-1.5 shrink-0">
                              {channel.emailPending && onOpenJobForEmail && (
                                <button
                                  type="button"
                                  onClick={() => onOpenJobForEmail(job.id)}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] rounded hover:bg-[#1E293B] whitespace-nowrap"
                                >
                                  <Mail className="w-3.5 h-3.5" />
                                  Generate CV &amp; Send Email
                                </button>
                              )}
                              {channel.emailPending && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await onUpdateFollowUpRecord(job.id, { emailSkipped: true });
                                    setBannerNotice(
                                      `Skipped Step 2 Email for ${job.company}. Use Call or WhatsApp below for direct follow-up.`
                                    );
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#52525B] bg-white border border-[#E4E4E7] rounded hover:text-[#18181B] whitespace-nowrap"
                                >
                                  <SkipForward className="w-3.5 h-3.5" />
                                  Skip Email
                                </button>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Inline Editable HR Email & Calling Phone */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 max-w-2xl">
                          <div className="flex items-center gap-1.5">
                            <Mail className="w-3.5 h-3.5 text-[#71717A] shrink-0" />
                            <input
                              type="email"
                              value={emailVal}
                              onChange={(e) =>
                                setEditingEmails((prev) => ({ ...prev, [job.id]: e.target.value }))
                              }
                              onBlur={() => void handleSaveInlineContact(job)}
                              placeholder="Company / Consultancy HR email"
                              className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#F8F9FA] border border-[#E4E4E7] rounded focus:bg-white focus:border-[#0F172A]"
                            />
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Phone className="w-3.5 h-3.5 text-[#71717A] shrink-0" />
                            <input
                              type="text"
                              value={phoneVal}
                              onChange={(e) =>
                                setEditingPhones((prev) => ({ ...prev, [job.id]: e.target.value }))
                              }
                              onBlur={() => void handleSaveInlineContact(job)}
                              placeholder="Calling phone / WhatsApp number"
                              className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#F8F9FA] border border-[#E4E4E7] rounded focus:bg-white focus:border-[#0F172A]"
                            />
                          </div>
                        </div>
                      </div>

                      {/* Right Actions */}
                      <div className="flex items-center flex-wrap gap-2 shrink-0">
                        {safeUrl && (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] whitespace-nowrap"
                          >
                            View Portal
                            <ExternalLink className="w-3 h-3 text-[#71717A]" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenJob(job.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] whitespace-nowrap"
                        >
                          Studio
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {/* Multi-Channel Follow-Up Action Row (Extract + Email + Call + WhatsApp + Outcome) */}
                    <div className="pt-3 border-t border-[#E4E4E7] flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center flex-wrap gap-2">
                        {(!hasEmail || dialDigits.length < 7) && (
                          <button
                            type="button"
                            disabled={isFinding}
                            onClick={() => void handleFindContact(job)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] bg-[#F8F9FA] border border-[#E4E4E7] rounded-md hover:bg-[#F1F5F9] disabled:opacity-50 whitespace-nowrap"
                          >
                            {isFinding ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5" />
                            )}
                            {isFinding
                              ? 'Extracting HR Contacts...'
                              : !hasEmail && dialDigits.length < 7
                                ? 'Extract HR Email & Phone'
                                : !hasEmail
                                  ? 'Extract HR Email'
                                  : 'Extract Calling Number'}
                          </button>
                        )}

                        {hasEmail && (
                          <button
                            type="button"
                            disabled={isSending}
                            onClick={() => void handleSendSingleFollowUp(job)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
                          >
                            {isSending ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Send className="w-3.5 h-3.5" />
                            )}
                            {isSending ? 'Sending...' : 'Send Follow-Up Email'}
                          </button>
                        )}

                        {dialDigits.length >= 7 && (
                          <a
                            href={`tel:${dialDigits}`}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#15803D] bg-[#F0FDF4] border border-[#BBF7D0] rounded-md hover:bg-[#DCFCE7] whitespace-nowrap"
                          >
                            <PhoneCall className="w-3.5 h-3.5" />
                            Call {phoneVal}
                          </a>
                        )}

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedCallScriptId(scriptOpen ? null : job.id)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] whitespace-nowrap"
                        >
                          {scriptOpen ? 'Hide Call Script' : 'Call Script & Log'}
                        </button>

                        <a
                          href={buildWhatsAppFollowUpUrl(job, profile, phoneVal)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                            !hasEmail || channel.emailSkipped
                              ? 'text-white bg-[#15803D] hover:bg-[#166534]'
                              : 'text-[#18181B] bg-white border border-[#E4E4E7] hover:bg-[#F8F9FA]'
                          }`}
                        >
                          <MessageCircle
                            className={`w-3.5 h-3.5 ${
                              !hasEmail || channel.emailSkipped ? 'text-white' : 'text-[#15803D]'
                            }`}
                          />
                          Share WhatsApp Message
                        </a>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            await onUpdateFollowUpRecord(job.id, { responded: true });
                            await onUpdateOutcome(job, { stage: 'screening' });
                            setBannerNotice(`${job.company} moved to Screening!`);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#15803D] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F0FDF4] whitespace-nowrap"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Got Response
                        </button>
                        <button
                          type="button"
                          onClick={() => void onUpdateOutcome(job, { stage: 'rejected' })}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#B91C1C] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#FEF2F2] whitespace-nowrap"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Reject
                        </button>
                      </div>
                    </div>

                    {/* Expandable 30-Second Call Follow-Up Script & Call Outcome Logger */}
                    {scriptOpen && (
                      <div className="p-4 bg-[#F8F9FA] border border-[#E4E4E7] rounded-md space-y-3">
                        <div className="text-xs font-semibold text-[#18181B]">
                          30-Second HR Follow-Up Call Script ({job.company})
                        </div>
                        <p className="text-xs text-[#3F3F46] leading-relaxed">
                          &ldquo;Hello, good day! My name is <strong>{profile.fullName || 'Candidate'}</strong>. I
                          recently applied for the <strong>{job.title}</strong> opening
                          {job.appliedDate ? ` on ${job.appliedDate}` : ''}. I am based in{' '}
                          {profile.location || 'Kolkata'} with direct experience in{' '}
                          {profile.skills.slice(0, 3).join(', ') || 'this domain'}. I wanted to quickly confirm if the
                          hiring team received my application and whether there is a suitable 5-minute slot to discuss
                          my fit.&rdquo;
                        </p>
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            type="text"
                            value={callNotesVal}
                            onChange={(e) =>
                              setCallNotesDraft((prev) => ({ ...prev, [job.id]: e.target.value }))
                            }
                            placeholder="Call outcome notes (e.g., HR asked to resend CV, interview next Tuesday...)"
                            className="flex-1 px-3 py-1.5 text-xs bg-white border border-[#E4E4E7] rounded focus:border-[#0F172A]"
                          />
                          <button
                            type="button"
                            onClick={() => void handleLogCallFollowUp(job)}
                            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0F172A] rounded hover:bg-[#1E293B] whitespace-nowrap"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Log Call Follow-Up
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
