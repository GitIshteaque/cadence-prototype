import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bot,
  CheckCircle2,
  CornerDownLeft,
  ExternalLink,
  FileUp,
  Globe,
  KeyRound,
  Loader2,
  Mail,
  MousePointerClick,
  OctagonAlert,
  Pause,
  Phone,
  Play,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import {
  pipelineApi,
  type AgentSessionSnapshot,
  type PortalLoginKey,
} from '../lib/pipelineApi';
import type { NewJobInput } from '../lib/store';
import {
  sanitizeSafeHttpUrl,
  type ApplicationStage,
  type CandidateProfile,
  type DiscoveredJobLead,
  type FollowUpRecord,
  type JobApplication,
  type TailoredPackage,
  type WorkspaceSettings,
} from '../types/cadence';

interface BrowserAgentViewProps {
  profile: CandidateProfile;
  profileReady: boolean;
  jobs: JobApplication[];
  settings: WorkspaceSettings;
  accountEmail?: string;
  queuedJobIds: string[];
  followUpRecords: Record<string, FollowUpRecord>;
  initialJobId?: string | null;
  onClearInitialJob?: () => void;
  initialPortalLogin?: { key: PortalLoginKey; name: string; url: string } | null;
  onClearInitialPortalLogin?: () => void;
  onCreateJob?: (input: NewJobInput, openImmediately?: boolean) => Promise<string>;
  onOpenSettings?: () => void;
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
  onUpdateFollowUpRecord: (jobId: string, patch: Partial<FollowUpRecord>) => Promise<void>;
  onRemoveFromQueue: (jobId: string) => Promise<void>;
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
  onOpenJob: (jobId: string) => void;
}

type AgentConsoleTab = 'portal_apply' | 'custom_task';

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function statusPillStyle(status: AgentSessionSnapshot['status']): string {
  switch (status) {
    case 'running':
      return 'bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]';
    case 'awaiting_permission':
      return 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]';
    case 'awaiting_human':
      return 'bg-[#FEF3C7] text-[#92400E] border-[#FCD34D]';
    case 'completed':
      return 'bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]';
    case 'error':
      return 'bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]';
    default:
      return 'bg-[#F8F9FA] text-[#52525B] border-[#E4E4E7]';
  }
}

function statusLabel(status: AgentSessionSnapshot['status']): string {
  switch (status) {
    case 'running':
      return 'Agent Navigating';
    case 'awaiting_permission':
      return 'Awaiting Your Permission';
    case 'awaiting_human':
      return 'Sign-In / Human Input Needed';
    case 'completed':
      return 'Completed';
    case 'error':
      return 'Error';
    case 'stopped':
      return 'Paused';
    default:
      return 'Idle';
  }
}

export function BrowserAgentView({
  profile,
  profileReady,
  jobs,
  settings,
  accountEmail = '',
  queuedJobIds,
  followUpRecords,
  initialJobId,
  onClearInitialJob,
  initialPortalLogin,
  onClearInitialPortalLogin,
  onCreateJob,
  onOpenSettings,
  onSaveTailoredPackage,
  onUpdateOutcome,
  onUpdateFollowUpRecord,
  onRemoveFromQueue,
  onMarkPortalApplied,
  onOpenJob,
}: BrowserAgentViewProps) {
  const [tab, setTab] = useState<AgentConsoleTab>('portal_apply');
  const [selectedJobId, setSelectedJobId] = useState<string>(initialJobId || '');
  const [autoApproveSubmit, setAutoApproveSubmit] = useState(false);

  // Built-in Job & Live Portal Search inside Browser Agent
  const [agentSearchQuery, setAgentSearchQuery] = useState('');
  const [liveSearchingPortals, setLiveSearchingPortals] = useState(false);
  const [livePortalResults, setLivePortalResults] = useState<DiscoveredJobLead[]>([]);

  // Custom general-purpose agent task inputs
  const [customUrl, setCustomUrl] = useState('');
  const [customGoal, setCustomGoal] = useState('');

  // Active live Chromium session state
  const [session, setSession] = useState<AgentSessionSnapshot | null>(null);
  const [starting, setStarting] = useState(false);
  const [forceStopping, setForceStopping] = useState(false);
  const [preparingMsg, setPreparingMsg] = useState('');
  const [interacting, setInteracting] = useState(false);
  const [savingLogin, setSavingLogin] = useState(false);
  const [sendingDiscoveredEmail, setSendingDiscoveredEmail] = useState(false);
  const [markingAppliedAction, setMarkingAppliedAction] = useState<'email_studio' | 'followup' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Interactive remote browser controls
  const [navUrlInput, setNavUrlInput] = useState('');
  const [typeInput, setTypeInput] = useState('');
  const [sensitiveTyping, setSensitiveTyping] = useState(false);
  const [resumeInstruction, setResumeInstruction] = useState('');
  const [clickRipple, setClickRipple] = useState<{ xPct: number; yPct: number } | null>(null);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  sessionIdRef.current = session?.sessionId || null;

  // Priority-2 candidates: queued jobs first (especially those missing HR email), then other active jobs with a portal URL
  const portalEligibleJobs = useMemo(() => {
    const queuedSet = new Set(queuedJobIds);
    const active = jobs.filter(
      (j) =>
        Boolean(sanitizeSafeHttpUrl(j.sourceUrl)) &&
        j.stage !== 'applied' &&
        j.stage !== 'rejected' &&
        j.stage !== 'withdrawn' &&
        j.stage !== 'signed'
    );
    return active.sort((a, b) => {
      const aQ = queuedSet.has(a.id) ? 1 : 0;
      const bQ = queuedSet.has(b.id) ? 1 : 0;
      if (bQ !== aQ) return bQ - aQ;
      const aNoEmail = !a.contactEmail?.trim() ? 1 : 0;
      const bNoEmail = !b.contactEmail?.trim() ? 1 : 0;
      if (bNoEmail !== aNoEmail) return bNoEmail - aNoEmail;
      return (b.fitScore ?? -1) - (a.fitScore ?? -1);
    });
  }, [jobs, queuedJobIds]);

  const filteredPortalJobs = useMemo(() => {
    const q = agentSearchQuery.trim().toLowerCase();
    if (!q) return portalEligibleJobs;
    return portalEligibleJobs.filter((j) =>
      `${j.title} ${j.company} ${j.location} ${j.sourceUrl} ${j.contactEmail || ''} ${j.contactPhone || ''}`
        .toLowerCase()
        .includes(q)
    );
  }, [portalEligibleJobs, agentSearchQuery]);

  const activeJob = useMemo(
    () => jobs.find((j) => j.id === selectedJobId) || filteredPortalJobs[0] || portalEligibleJobs[0] || null,
    [jobs, selectedJobId, filteredPortalJobs, portalEligibleJobs]
  );

  // Always resolve the exact job belonging to the live Browser Agent session (never drifts when portalEligibleJobs changes)
  const sessionJob = useMemo(() => {
    if (session?.jobId) {
      const exact = jobs.find((j) => j.id === session.jobId);
      if (exact) return exact;
    }
    return activeJob;
  }, [session?.jobId, jobs, activeJob]);

  // Sync if launched from Queue, Discover, Pipeline, or Studio with a specific job
  useEffect(() => {
    if (initialJobId) {
      setTab('portal_apply');
      setSelectedJobId(initialJobId);
      onClearInitialJob?.();
    }
  }, [initialJobId, onClearInitialJob]);

  // Launch persistent secondary browser directly to portal sign-in when triggered from Settings
  useEffect(() => {
    if (!initialPortalLogin) return;
    const portal = initialPortalLogin;
    onClearInitialPortalLogin?.();

    let cancelled = false;
    async function openPortalLogin() {
      setError(null);
      setNotice(null);
      setStarting(true);
      setPreparingMsg(`Opening ${portal.name} sign-in in your persistent secondary browser...`);
      try {
        if (sessionIdRef.current) {
          await pipelineApi.closeAgentSession(sessionIdRef.current);
          if (!cancelled) setSession(null);
        }
        const { data: snap } = await pipelineApi.startAgentSession({
          url: portal.url,
          mode: 'portal_login',
          goal: `Sign in to ${portal.name} inside your persistent non-incognito secondary browser.`,
          profile,
          accountEmail: accountEmail || profile.email,
          autoApproveSubmit: false,
        });
        if (!cancelled) {
          setSession(snap);
          setNotice(
            `Opened ${portal.name} in your persistent secondary browser. Sign in once on the live screen below—your login stays saved for all future applications.`
          );
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : `Could not open ${portal.name} login.`);
        }
      } finally {
        if (!cancelled) {
          setStarting(false);
          setPreparingMsg('');
        }
      }
    }
    void openPortalLogin();
    return () => {
      cancelled = true;
    };
  }, [initialPortalLogin, onClearInitialPortalLogin, profile]);

  // Keep editable URL bar synced with live browser URL
  useEffect(() => {
    if (session?.currentUrl) {
      setNavUrlInput(session.currentUrl);
    }
  }, [session?.currentUrl]);

  // Fast 650ms live polling while the agent session is running
  useEffect(() => {
    if (!session?.sessionId || session.status !== 'running') return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const snap = await pipelineApi.getAgentSession(session.sessionId);
        if (!cancelled) {
          setSession(snap);
        }
      } catch {
        // ignore transient poll hiccup
      }
    }, 650);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [session?.sessionId, session?.status]);

  // Close browser tab cleanly if user leaves view (persistent logins stay saved on disk)
  useEffect(() => {
    return () => {
      if (sessionIdRef.current) {
        void pipelineApi.closeAgentSession(sessionIdRef.current);
      }
    };
  }, []);

  async function handleLaunchPortalApply(job: JobApplication) {
    const safeUrl = sanitizeSafeHttpUrl(job.sourceUrl);
    if (!safeUrl) {
      setError(`"${job.title}" does not have a valid portal URL to navigate to.`);
      return;
    }

    setError(null);
    setNotice(null);
    setStarting(true);

    try {
      // Close any existing active browser session cleanly first
      if (session?.sessionId) {
        await pipelineApi.closeAgentSession(session.sessionId);
        setSession(null);
      }

      // Auto-draft Tailored CV PDF if missing and profile is ready so the agent can attach it to <input type="file">
      let pkgToUse: TailoredPackage | null = job.tailoredPackage || null;
      if (!pkgToUse && profileReady) {
        setPreparingMsg(`Preparing tailored ATS CV PDF for ${job.company}...`);
        try {
          const { data: drafted } = await pipelineApi.draftPackage(profile, job, job.evaluation);
          pkgToUse = drafted;
          await onSaveTailoredPackage(job, drafted, false);
        } catch {
          // Proceed with verified profile fields even if LLM drafting hits quota
        }
      }

      setPreparingMsg(`Launching live Chromium browser & opening ${job.company} portal...`);
      const { data: snap } = await pipelineApi.startAgentSession({
        url: safeUrl,
        mode: 'job_apply',
        job,
        profile,
        tailoredPackage: pkgToUse,
        accountEmail: accountEmail || profile.email,
        autoApproveSubmit,
      });

      setSelectedJobId(job.id);
      setSession(snap);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start Browser Agent.');
    } finally {
      setStarting(false);
      setPreparingMsg('');
    }
  }

  async function handleLaunchCustomTask(e: React.FormEvent) {
    e.preventDefault();
    const safeUrl = sanitizeSafeHttpUrl(customUrl.trim());
    if (!safeUrl) {
      setError('Enter a valid starting URL beginning with https://');
      return;
    }
    if (!customGoal.trim()) {
      setError('Describe the task you want the Browser Agent to accomplish.');
      return;
    }

    setError(null);
    setNotice(null);
    setStarting(true);
    setPreparingMsg('Launching live Chromium browser for your agent task...');

    try {
      if (session?.sessionId) {
        await pipelineApi.closeAgentSession(session.sessionId);
        setSession(null);
      }
      const { data: snap } = await pipelineApi.startAgentSession({
        url: safeUrl,
        goal: customGoal.trim(),
        mode: 'custom_task',
        profile,
        accountEmail: accountEmail || profile.email,
        autoApproveSubmit: false,
      });
      setSession(snap);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to launch custom Browser Agent task.');
    } finally {
      setStarting(false);
      setPreparingMsg('');
    }
  }

  async function handleViewportClick(e: React.MouseEvent<HTMLImageElement>) {
    if (!session || interacting || !imgRef.current) return;
    const rect = imgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const relX = (e.clientX - rect.left) / rect.width;
    const relY = (e.clientY - rect.top) / rect.height;
    const x = Math.round(relX * session.viewport.width);
    const y = Math.round(relY * session.viewport.height);

    setClickRipple({ xPct: relX * 100, yPct: relY * 100 });
    window.setTimeout(() => setClickRipple(null), 650);

    setInteracting(true);
    setError(null);
    try {
      const { data } = await pipelineApi.interactAgentSession(session.sessionId, {
        type: 'click',
        x,
        y,
      });
      setSession(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Click action failed.');
    } finally {
      setInteracting(false);
    }
  }

  async function handleSendTypedInput(pressEnter: boolean) {
    if (!session || interacting || !typeInput) return;
    setInteracting(true);
    setError(null);
    const valueToSend = typeInput;
    setTypeInput('');
    try {
      const { data } = await pipelineApi.interactAgentSession(session.sessionId, {
        type: 'type',
        text: valueToSend,
        pressEnter,
        sensitive: sensitiveTyping,
      });
      setSession(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Typing into browser failed.');
    } finally {
      setInteracting(false);
    }
  }

  async function handleSimpleBrowserAction(
    action:
      | { type: 'scroll'; direction: 'up' | 'down' }
      | { type: 'back' }
      | { type: 'key'; key: string }
      | { type: 'navigate'; url: string }
      | { type: 'upload_cv' }
  ) {
    if (!session || interacting) return;
    setInteracting(true);
    setError(null);
    try {
      const { data } = await pipelineApi.interactAgentSession(session.sessionId, action);
      setSession(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Browser action failed.');
    } finally {
      setInteracting(false);
    }
  }

  async function handleApproveSubmit() {
    if (!session || interacting) return;
    setInteracting(true);
    setError(null);
    try {
      const { data } = await pipelineApi.approveAgentSession(session.sessionId);
      setSession(data);
      const targetJob = (data.jobId ? jobs.find((j) => j.id === data.jobId) : null) || sessionJob;
      if (data.status === 'completed' && targetJob) {
        await handleCompletePortalStep(targetJob, 'none', data);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Permission approval action failed.');
    } finally {
      setInteracting(false);
    }
  }

  async function handleResumeAgent() {
    if (!session || interacting) return;
    setInteracting(true);
    setError(null);
    try {
      const { data } = await pipelineApi.resumeAgentSession(
        session.sessionId,
        resumeInstruction.trim() || undefined
      );
      setResumeInstruction('');
      setSession(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resume agent.');
    } finally {
      setInteracting(false);
    }
  }

  async function handleStopAgent() {
    if (!session) return;
    try {
      const { data } = await pipelineApi.stopAgentSession(session.sessionId);
      setSession(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not pause agent.');
    }
  }

  async function handleCloseSession() {
    if (!session) return;
    const id = session.sessionId;
    setSession(null);
    await pipelineApi.closeAgentSession(id);
  }

  async function handleForceStopAll() {
    setForceStopping(true);
    setError(null);
    try {
      const { data } = await pipelineApi.forceStopAgent();
      setSession(null);
      setStarting(false);
      setInteracting(false);
      setPreparingMsg('');
      setNotice(
        data.killedCount > 0
          ? `Force Stop executed: immediately halted ${data.killedCount} active browser session${data.killedCount > 1 ? 's' : ''}. Your saved Google & portal logins remain intact.`
          : 'Force Stop executed: all browser agent activity is halted.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Force stop encountered an error.');
    } finally {
      setForceStopping(false);
    }
  }

  async function handleLivePortalSearch(e: React.FormEvent) {
    e.preventDefault();
    const role = agentSearchQuery.trim() || profile.hardGates.targetRoles[0] || profile.headline || 'Customer Support';
    setLiveSearchingPortals(true);
    setError(null);
    try {
      const { data } = await pipelineApi.discoverJobs({
        roleQuery: role,
        location: profile.hardGates.preferredLocations[0] || profile.location || 'Kolkata, West Bengal, India',
        workMode: 'Any',
        keywords: profile.skills.slice(0, 5).join(', '),
        profile,
        sourceMode: 'all',
        includeRemoteInternational: true,
        strictConnectedOnly: true,
        page: 1,
        freshOnly: false,
      });
      setLivePortalResults((data.leads || []).filter((l) => Boolean(sanitizeSafeHttpUrl(l.sourceUrl))).slice(0, 12));
      if (!data.leads?.length) {
        setNotice(`No live portal postings matched "${role}". Try a broader job title.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Live portal search failed.');
    } finally {
      setLiveSearchingPortals(false);
    }
  }

  async function handleDirectApplyDiscoveredLead(lead: DiscoveredJobLead) {
    const safeUrl = sanitizeSafeHttpUrl(lead.sourceUrl);
    if (!safeUrl) return;
    setError(null);
    setStarting(true);
    setPreparingMsg(`Opening direct link on ${lead.sourcePortal || 'portal'} for ${lead.company}...`);
    try {
      let savedJobId: string | undefined;
      if (onCreateJob) {
        savedJobId = await onCreateJob(
          {
            title: lead.title,
            company: lead.company,
            location: lead.location,
            workMode: lead.workMode,
            compensation: lead.compensation,
            sourceUrl: safeUrl,
            sourceType: 'search',
            description: lead.summary,
            requirements: lead.requirements,
            niceToHaves: [],
            contactEmail: lead.contactEmail || '',
            contactPhone: lead.contactPhone || '',
            contactName: lead.contactName || '',
            initialFitScore: typeof lead.matchRating === 'number' ? lead.matchRating : -1,
          },
          false
        );
      }
      if (session?.sessionId) {
        await pipelineApi.closeAgentSession(session.sessionId);
        setSession(null);
      }
      const { data: snap } = await pipelineApi.startAgentSession({
        url: safeUrl,
        mode: 'job_apply',
        job: {
          id: savedJobId,
          title: lead.title,
          company: lead.company,
          location: lead.location,
          sourceUrl: safeUrl,
          contactEmail: lead.contactEmail || '',
          contactPhone: lead.contactPhone || '',
        },
        profile,
        autoApproveSubmit,
      });
      if (savedJobId) setSelectedJobId(savedJobId);
      setSession(snap);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open direct job link.');
    } finally {
      setStarting(false);
      setPreparingMsg('');
    }
  }

  async function handleCompletePortalStep(
    job: JobApplication,
    redirect: 'email_studio' | 'followup' | 'none',
    snap?: AgentSessionSnapshot | null
  ) {
    if (markingAppliedAction) return;
    setError(null);
    if (redirect !== 'none') setMarkingAppliedAction(redirect);
    try {
      const effectiveSnap = snap || session;
      if (onMarkPortalApplied) {
        // Close live Chromium tab first if we are navigating away to Studio or Follow-Up
        if (redirect !== 'none' && session?.sessionId) {
          const closingId = session.sessionId;
          setSession(null);
          await pipelineApi.closeAgentSession(closingId).catch(() => undefined);
        }
        await onMarkPortalApplied(job, {
          discoveredEmail: effectiveSnap?.discoveredEmail || '',
          discoveredPhone: effectiveSnap?.discoveredPhone || '',
          currentUrl: effectiveSnap?.currentUrl || job.sourceUrl,
          skipEmail: redirect === 'followup',
          redirect,
        });
      } else {
        const appliedOn = todayIso();
        const nextDue = addDaysIso(3);
        const noteLine = `[${appliedOn}] Applied via Browser Agent (${effectiveSnap?.currentUrl || job.sourceUrl}).`;
        const mergedNotes = [job.notes?.trim(), noteLine].filter(Boolean).join('\n').slice(0, 5800);
        await onUpdateOutcome(job, {
          stage: 'applied',
          appliedDate: appliedOn,
          notes: mergedNotes,
          contactEmail: effectiveSnap?.discoveredEmail || job.contactEmail || '',
          contactPhone: effectiveSnap?.discoveredPhone || job.contactPhone || '',
        });
        await onUpdateFollowUpRecord(job.id, {
          followUpCount: followUpRecords[job.id]?.followUpCount || 0,
          portalApplied: true,
          portalAppliedAt: appliedOn,
          emailSkipped: redirect === 'followup',
          nextFollowUpDueAt: nextDue,
          responded: false,
        });
        await onRemoveFromQueue(job.id);
        if (redirect === 'email_studio') {
          await handleCloseSession();
          onOpenJob(job.id);
        }
      }

      if (redirect === 'none') {
        setNotice(
          `Step 1 complete: "${job.title}" at ${job.company} marked Applied on portal. Click "Proceed to CV & Email" for Step 2, or "Skip Email → Follow-Up".`
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? `Could not save application status: ${err.message}`
          : 'Could not save application status. Please retry.'
      );
    } finally {
      setMarkingAppliedAction(null);
    }
  }

  async function handleSwitchToPriority1Email(job: JobApplication, discoveredEmail: string) {
    setSendingDiscoveredEmail(true);
    setError(null);
    try {
      let pkg = job.tailoredPackage;
      if (!pkg) {
        const { data: drafted } = await pipelineApi.draftPackage(profile, job, job.evaluation);
        pkg = drafted;
        await onSaveTailoredPackage(job, drafted, false);
      }

      const candidateName = pkg.cv.fullName || profile.fullName || 'Candidate';
      await pipelineApi.sendEmail({
        to: discoveredEmail,
        replyTo: settings.defaultReplyToEmail || profile.email || undefined,
        subject: `Application: ${job.title} — ${candidateName}`,
        attachCv: true,
        attachCoverLetter: true,
        jobTitle: job.title,
        company: job.company,
        tailoredPackage: pkg,
      });

      const appliedOn = todayIso();
      await onUpdateOutcome(job, {
        stage: 'applied',
        appliedDate: appliedOn,
        contactEmail: discoveredEmail,
        contactPhone: session?.discoveredPhone || job.contactPhone || '',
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
      setNotice(
        `Priority-1 Email sent directly to ${discoveredEmail} with Tailored CV + Cover Letter PDF!`
      );
      await handleCloseSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send Priority-1 email.');
    } finally {
      setSendingDiscoveredEmail(false);
    }
  }

  const nextPortalJob = useMemo(() => {
    if (!activeJob) return null;
    return portalEligibleJobs.find((j) => j.id !== activeJob.id) || null;
  }, [portalEligibleJobs, activeJob]);

  return (
    <div className="max-w-6xl mx-auto space-y-6 pb-16">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E4E4E7] pb-5">
        <div className="space-y-1">
          <div className="flex items-center flex-wrap gap-2">
            <h1 className="text-2xl font-semibold tracking-tight text-[#18181B]">
              Browser Agent Console
            </h1>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium bg-[#F0FDF4] text-[#15803D] border border-[#BBF7D0] rounded">
              <Bot className="w-3 h-3" />
              Persistent Secondary Browser (Non-Incognito)
            </span>
          </div>
          <p className="text-sm text-[#52525B]">
            Opens your direct job portal URL immediately (no Google Search detours) using your persistent Google &amp;
            portal logins, fills fields in a single fast pass, and gives you Pause, Stop, and Force Stop controls.
          </p>
        </div>

        <div className="flex items-center flex-wrap gap-2 self-start sm:self-auto">
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] whitespace-nowrap"
            >
              <Settings className="w-3.5 h-3.5" />
              Portal Logins
            </button>
          )}
          {(session || starting) && (
            <button
              type="button"
              disabled={forceStopping}
              onClick={() => void handleForceStopAll()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#B91C1C] rounded-md hover:bg-[#991B1B] disabled:opacity-50 whitespace-nowrap"
            >
              {forceStopping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <OctagonAlert className="w-3.5 h-3.5" />}
              Force Stop
            </button>
          )}
          <div className="inline-flex items-center gap-1 p-1 bg-white border border-[#E4E4E7] rounded-md">
            <button
              type="button"
              onClick={() => setTab('portal_apply')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                tab === 'portal_apply' ? 'bg-[#0F172A] text-white' : 'text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Portal Auto-Apply ({portalEligibleJobs.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('custom_task')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                tab === 'custom_task' ? 'bg-[#0F172A] text-white' : 'text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              Custom Web Task
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3.5 bg-white border border-[#B91C1C]/30 rounded-md text-xs text-[#B91C1C] flex items-center justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-[#71717A] hover:text-[#18181B] shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {notice && (
        <div className="p-3.5 bg-[#F0FDF4] border border-[#BBF7D0] rounded-md text-xs text-[#15803D] flex items-center justify-between gap-3">
          <span className="font-medium">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-[#15803D]/70 hover:text-[#15803D] shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODE 1: PRIORITY-2 PORTAL AUTO-APPLY & BUILT-IN JOB SEARCH        */}
      {/* ================================================================= */}
      {tab === 'portal_apply' && (
        <div className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-[#18181B]">
                Direct Portal Auto-Apply &amp; Built-In Job Search
              </div>
              <p className="text-xs text-[#52525B]">
                Search your queued roles or search live across LinkedIn, Shine, Apna, and Internshala right here—click
                any role to jump straight to its direct link in your persistent secondary browser.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-[#52525B] cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={autoApproveSubmit}
                onChange={(e) => setAutoApproveSubmit(e.target.checked)}
                className="rounded border-[#D4D4D8]"
              />
              <span>Auto-approve final Submit</span>
            </label>
          </div>

          {/* Built-in Search Bar (filters saved/queued AND runs Live Portal Search) */}
          <form onSubmit={handleLivePortalSearch} className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={agentSearchQuery}
                onChange={(e) => setAgentSearchQuery(e.target.value)}
                placeholder="Search saved roles or type a job title to live-search portals (e.g. Customer Support, CRM)..."
                className="w-full pl-8 pr-3 py-2 text-xs bg-[#F8F9FA] border border-[#E4E4E7] rounded-md focus:bg-white focus:border-[#0F172A]"
              />
            </div>
            <button
              type="submit"
              disabled={liveSearchingPortals}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-50 whitespace-nowrap"
            >
              {liveSearchingPortals ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Globe className="w-3.5 h-3.5" />}
              {liveSearchingPortals ? 'Searching Portals...' : 'Live Search Portals'}
            </button>
          </form>

          {/* Saved / Queued Direct Launch Picker */}
          {filteredPortalJobs.length === 0 ? (
            <div className="p-4 text-center bg-[#F8F9FA] border border-[#E4E4E7] rounded-md text-xs text-[#52525B]">
              {portalEligibleJobs.length === 0
                ? 'No pending saved jobs with portal links yet. Use "Live Search Portals" above or Discover & Intake.'
                : `No saved roles match "${agentSearchQuery}". Click "Live Search Portals" to discover fresh openings.`}
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <select
                value={activeJob?.id || ''}
                onChange={(e) => setSelectedJobId(e.target.value)}
                className="flex-1 px-3 py-2 text-xs bg-[#F8F9FA] border border-[#E4E4E7] rounded-md text-[#18181B]"
              >
                {filteredPortalJobs.map((j) => {
                  const isQueued = queuedJobIds.includes(j.id);
                  const noEmail = !j.contactEmail?.trim();
                  return (
                    <option key={j.id} value={j.id}>
                      {isQueued ? '[Queued] ' : ''}
                      {j.fitScore >= 0 ? `(${j.fitScore}%) ` : ''}
                      {j.company} — {j.title} {noEmail ? '· Portal Apply' : `· ${j.contactEmail}`}
                    </option>
                  );
                })}
              </select>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={!activeJob || starting}
                  onClick={() => activeJob && void handleLaunchPortalApply(activeJob)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
                >
                  {starting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  {starting ? 'Opening Direct Link...' : 'Direct Open & Apply'}
                </button>
                {activeJob && (
                  <button
                    type="button"
                    onClick={() => onOpenJob(activeJob.id)}
                    className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] whitespace-nowrap"
                  >
                    Studio
                    <ArrowRight className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Live Portal Search Results right inside Browser Agent */}
          {livePortalResults.length > 0 && (
            <div className="pt-3 border-t border-[#E4E4E7] space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#18181B]">
                  Live Portal Results ({livePortalResults.length}) — click to open directly
                </span>
                <button
                  type="button"
                  onClick={() => setLivePortalResults([])}
                  className="text-[#71717A] hover:text-[#18181B]"
                >
                  Clear Results
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-60 overflow-y-auto pr-1">
                {livePortalResults.map((lead, idx) => (
                  <div
                    key={`${lead.company}-${lead.title}-${idx}`}
                    className="p-2.5 bg-[#F8F9FA] border border-[#E4E4E7] rounded-md flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {typeof lead.matchRating === 'number' && (
                          <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold bg-[#F0FDF4] text-[#15803D] border border-[#BBF7D0] rounded">
                            {lead.matchRating}%
                          </span>
                        )}
                        <span className="px-1.5 py-0.5 text-[10px] font-medium bg-white border border-[#E4E4E7] rounded text-[#0F172A]">
                          {lead.sourcePortal || 'Portal'}
                        </span>
                        <span className="text-xs font-semibold text-[#18181B] truncate">{lead.title}</span>
                      </div>
                      <div className="text-[11px] text-[#52525B] truncate">
                        {lead.company} · {lead.location}
                      </div>
                      {(lead.contactEmail || lead.contactPhone) && (
                        <div className="flex items-center gap-2 text-[10px] font-mono text-[#15803D] truncate">
                          {lead.contactEmail && (
                            <span className="inline-flex items-center gap-0.5 truncate">
                              <Mail className="w-2.5 h-2.5 shrink-0" />
                              {lead.contactEmail}
                            </span>
                          )}
                          {lead.contactPhone && (
                            <span className="inline-flex items-center gap-0.5 shrink-0">
                              <Phone className="w-2.5 h-2.5 shrink-0" />
                              {lead.contactPhone}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={starting}
                      onClick={() => void handleDirectApplyDiscoveredLead(lead)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-white bg-[#0F172A] rounded hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <Play className="w-3 h-3" />
                      Open &amp; Apply
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {preparingMsg && (
            <div className="flex items-center gap-2 text-xs text-[#0F172A] font-medium pt-1">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>{preparingMsg}</span>
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* MODE 2: GENERAL-PURPOSE CUSTOM WEB AGENT TASK                     */}
      {/* ================================================================= */}
      {tab === 'custom_task' && (
        <form onSubmit={handleLaunchCustomTask} className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
          <div className="space-y-0.5">
            <div className="text-sm font-semibold text-[#18181B]">
              Run Any Autonomous Web Task (Gemini Agent Mode)
            </div>
            <p className="text-xs text-[#52525B]">
              Give the Browser Agent any starting URL and objective—research company careers pages, inspect Kolkata
              listings, locate HR contacts, or complete custom web workflows while watching live.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-5">
              <label className="block text-[11px] font-medium text-[#52525B] mb-1">Starting URL</label>
              <input
                type="url"
                value={customUrl}
                onChange={(e) => setCustomUrl(e.target.value)}
                placeholder="https://www.shine.com/job-search/customer-support-jobs-in-kolkata"
                className="w-full px-3 py-2 text-xs font-mono bg-[#F8F9FA] border border-[#E4E4E7] rounded-md focus:bg-white focus:border-[#0F172A]"
                required
              />
            </div>
            <div className="md:col-span-7">
              <label className="block text-[11px] font-medium text-[#52525B] mb-1">Agent Objective / Instructions</label>
              <input
                type="text"
                value={customGoal}
                onChange={(e) => setCustomGoal(e.target.value)}
                placeholder="Open the Careers/Contact page, find Kolkata HR email or hiring form, and report back"
                className="w-full px-3 py-2 text-xs bg-[#F8F9FA] border border-[#E4E4E7] rounded-md focus:bg-white focus:border-[#0F172A]"
                required
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-[#71717A]">Quick tasks:</span>
              {[
                {
                  label: 'Shine Kolkata Support',
                  url: 'https://www.shine.com/job-search/customer-support-jobs-in-kolkata',
                  goal: 'Inspect the latest Kolkata customer support openings and identify direct walk-in or recruiter details.',
                },
                {
                  label: 'Apna Kolkata Hiring',
                  url: 'https://apna.co/jobs/customer_support-jobs-in-kolkata',
                  goal: 'Inspect active Kolkata customer support roles, check salary and hiring requirements, and summarize the top 3 matches.',
                },
                {
                  label: 'Internshala Kolkata',
                  url: 'https://internshala.com/jobs/jobs-in-kolkata/',
                  goal: 'Inspect active fresher-friendly roles in Kolkata and identify the best fit openings for a B.Com / CRM / Customer Support profile.',
                },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setCustomUrl(preset.url);
                    setCustomGoal(preset.goal);
                  }}
                  className="px-2 py-1 text-[11px] text-[#52525B] bg-[#F8F9FA] border border-[#E4E4E7] rounded hover:text-[#18181B] hover:border-[#D4D4D8]"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <button
              type="submit"
              disabled={starting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
            >
              {starting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bot className="w-3.5 h-3.5" />}
              {starting ? 'Starting Browser...' : 'Start Agent Task'}
            </button>
          </div>
        </form>
      )}

      {/* ================================================================= */}
      {/* LIVE AGENT WORKSPACE (CHROMIUM SCREEN + STEP-BY-STEP LOG)         */}
      {/* ================================================================= */}
      {session ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* LEFT 8 COLS: Live Interactive Chromium Screen & Controls */}
          <div className="lg:col-span-8 bg-white border border-[#E4E4E7] rounded-lg overflow-hidden">
            {/* Browser Chrome Bar */}
            <div className="px-3.5 py-2.5 bg-[#F8F9FA] border-b border-[#E4E4E7] flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  title="Go Back"
                  disabled={interacting}
                  onClick={() => void handleSimpleBrowserAction({ type: 'back' })}
                  className="p-1.5 text-[#52525B] hover:text-[#18181B] bg-white border border-[#E4E4E7] rounded disabled:opacity-40"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  title="Scroll Up"
                  disabled={interacting}
                  onClick={() => void handleSimpleBrowserAction({ type: 'scroll', direction: 'up' })}
                  className="p-1.5 text-[#52525B] hover:text-[#18181B] bg-white border border-[#E4E4E7] rounded disabled:opacity-40"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  title="Scroll Down"
                  disabled={interacting}
                  onClick={() => void handleSimpleBrowserAction({ type: 'scroll', direction: 'down' })}
                  className="p-1.5 text-[#52525B] hover:text-[#18181B] bg-white border border-[#E4E4E7] rounded disabled:opacity-40"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (navUrlInput.trim()) {
                    void handleSimpleBrowserAction({ type: 'navigate', url: navUrlInput.trim() });
                  }
                }}
                className="flex-1 min-w-[180px] flex items-center gap-1"
              >
                <input
                  type="url"
                  value={navUrlInput}
                  onChange={(e) => setNavUrlInput(e.target.value)}
                  className="w-full px-2.5 py-1 text-[11px] font-mono bg-white border border-[#E4E4E7] rounded text-[#18181B]"
                />
                <button
                  type="submit"
                  disabled={interacting}
                  className="px-2 py-1 text-[11px] font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded hover:bg-[#F1F5F9]"
                >
                  Go
                </button>
              </form>

              <div className="flex items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium border rounded whitespace-nowrap ${statusPillStyle(
                    session.status
                  )}`}
                >
                  {session.status === 'running' && <Loader2 className="w-3 h-3 animate-spin" />}
                  {statusLabel(session.status)}
                </span>

                {session.status === 'running' ? (
                  <button
                    type="button"
                    onClick={() => void handleStopAgent()}
                    title="Pause autonomous loop while keeping page open"
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded hover:bg-[#FEF3C7]"
                  >
                    <Pause className="w-3 h-3" />
                    Pause
                  </button>
                ) : session.mode !== 'portal_login' ? (
                  <button
                    type="button"
                    disabled={interacting}
                    onClick={() => void handleResumeAgent()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-white bg-[#0F172A] rounded hover:bg-[#1E293B] disabled:opacity-50"
                  >
                    <Play className="w-3 h-3" />
                    Resume
                  </button>
                ) : null}

                <button
                  type="button"
                  title="Stop & close this tab cleanly (keeps saved portal logins)"
                  onClick={() => void handleCloseSession()}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded hover:bg-[#F1F5F9]"
                >
                  <Square className="w-3 h-3" />
                  Stop
                </button>

                <button
                  type="button"
                  disabled={forceStopping}
                  title="Emergency Force Stop: immediately kills all running agent loops & browser tabs"
                  onClick={() => void handleForceStopAll()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-white bg-[#B91C1C] rounded hover:bg-[#991B1B] disabled:opacity-50"
                >
                  <OctagonAlert className="w-3 h-3" />
                  Force Stop
                </button>
              </div>
            </div>

            {/* Persistent Portal Sign-In Banner when launched from Settings */}
            {session.mode === 'portal_login' && (
              <div className="px-4 py-2.5 bg-[#EFF6FF] border-b border-[#BFDBFE] flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-[#1E3A8A]">
                  <KeyRound className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    <strong>Persistent Sign-In Mode:</strong> Click on the screen below and use{' '}
                    <strong>Protected OTP/Pass</strong> to sign in once. Cookies &amp; session tokens stay saved on disk.
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={savingLogin}
                    onClick={async () => {
                      setSavingLogin(true);
                      setError(null);
                      try {
                        const { data: statuses } = await pipelineApi.saveAndVerifyAgentPortals();
                        const connectedList = statuses.filter((p) => p.connected).map((p) => p.name);
                        setNotice(
                          connectedList.length > 0
                            ? `Login saved & verified on disk: ${connectedList.join(', ')}. Future applications will stay signed in automatically.`
                            : 'Browser cookies & session storage flushed to disk. Make sure you finished signing in on the live screen above.'
                        );
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Could not verify saved portal login.');
                      } finally {
                        setSavingLogin(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1 text-xs font-medium text-white bg-[#15803D] rounded hover:bg-[#166534] disabled:opacity-50"
                  >
                    {savingLogin ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3" />}
                    Save &amp; Verify Login
                  </button>
                  {onOpenSettings && (
                    <button
                      type="button"
                      disabled={savingLogin}
                      onClick={async () => {
                        setSavingLogin(true);
                        try {
                          await pipelineApi.saveAndVerifyAgentPortals().catch(() => undefined);
                          await handleCloseSession();
                          onOpenSettings();
                        } finally {
                          setSavingLogin(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1 text-xs font-medium text-white bg-[#0F172A] rounded hover:bg-[#1E293B] disabled:opacity-50"
                    >
                      Done — Back to Settings
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Priority-1 Discovery Banner if JS-Rendered Page Revealed an HR Email */}
            {session.discoveredEmail && sessionJob && session.mode === 'job_apply' && (
              <div className="px-4 py-2.5 bg-[#F0FDF4] border-b border-[#BBF7D0] flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-[#15803D]">
                  <Mail className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Verified company email discovered on live page:{' '}
                    <strong className="font-mono">{session.discoveredEmail}</strong>
                  </span>
                </div>
                <button
                  type="button"
                  disabled={sendingDiscoveredEmail}
                  onClick={() => void handleSwitchToPriority1Email(sessionJob, session.discoveredEmail)}
                  className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-white bg-[#15803D] rounded hover:bg-[#166534] disabled:opacity-50"
                >
                  {sendingDiscoveredEmail && <Loader2 className="w-3 h-3 animate-spin" />}
                  Switch to Priority-1 Email &amp; Send
                </button>
              </div>
            )}

            {/* PERMISSION APPROVAL GATE */}
            {session.status === 'awaiting_permission' && session.pendingAction && (
              <div className="p-4 bg-[#FFFBEB] border-b border-[#FDE68A] space-y-3">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" />
                  <div className="space-y-1 flex-1">
                    <div className="text-xs font-semibold text-[#92400E]">
                      Permission Required Before Final Submission
                    </div>
                    <p className="text-xs text-[#92400E]/90 leading-relaxed">{session.pendingAction.message}</p>
                    {session.filledFields.length > 0 && (
                      <div className="pt-1 flex flex-wrap gap-1.5">
                        {session.filledFields.slice(0, 6).map((f) => (
                          <span
                            key={f.label}
                            className="px-2 py-0.5 text-[11px] bg-white border border-[#FDE68A] rounded text-[#78350F]"
                          >
                            {f.label}: <strong>{f.value.slice(0, 28)}</strong>
                          </span>
                        ))}
                        {session.cvAttached && (
                          <span className="px-2 py-0.5 text-[11px] bg-[#F0FDF4] border border-[#BBF7D0] rounded text-[#15803D] font-medium">
                            Tailored CV PDF Attached
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={interacting}
                    onClick={() => void handleApproveSubmit()}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-[#15803D] rounded-md hover:bg-[#166534] disabled:opacity-50"
                  >
                    {interacting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                    Approve &amp; Submit Application
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleStopAgent()}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#78350F] bg-white border border-[#FDE68A] rounded-md hover:bg-[#FEF3C7]"
                  >
                    <Square className="w-3 h-3" />
                    Hold / Edit Manually
                  </button>
                </div>
              </div>
            )}

            {/* HUMAN SIGN-IN / OTP / CAPTCHA CHECKPOINT */}
            {session.status === 'awaiting_human' && session.pendingAction && (
              <div className="p-4 bg-[#FEF3C7]/70 border-b border-[#FCD34D] space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="w-4 h-4 text-[#92400E] shrink-0 mt-0.5" />
                  <div className="space-y-1 flex-1">
                    <div className="text-xs font-semibold text-[#92400E]">
                      {session.pendingAction.type === 'login_required'
                        ? 'Portal Sign-In Needed (Session Stays Logged In)'
                        : session.pendingAction.type === 'otp_or_captcha'
                          ? 'OTP / Verification Checkpoint'
                          : 'Agent Paused for Your Guidance'}
                    </div>
                    <p className="text-xs text-[#78350F] leading-relaxed">{session.pendingAction.message}</p>
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <input
                    type="text"
                    value={resumeInstruction}
                    onChange={(e) => setResumeInstruction(e.target.value)}
                    placeholder="Optional instruction for agent (e.g., 'Click Easy Apply now' or 'Skip salary question')"
                    className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-[#FCD34D] rounded-md text-[#18181B]"
                  />
                  <button
                    type="button"
                    disabled={interacting}
                    onClick={() => void handleResumeAgent()}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Resume Agent
                  </button>
                </div>
              </div>
            )}

            {/* COMPLETED SUMMARY BANNER — 2-Step Apply Handoff (Step 1 Portal Done → Step 2 CV & Email or Follow-Up) */}
            {session.status === 'completed' && (
              <div className="p-4 bg-[#F0FDF4] border-b border-[#BBF7D0] space-y-3">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-[#15803D] flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    Step 1 Complete — Portal Application Submitted
                  </div>
                  <p className="text-xs text-[#166534] leading-relaxed">{session.finalSummary}</p>
                </div>
                {session.mode === 'job_apply' && sessionJob && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={markingAppliedAction !== null}
                      onClick={() => void handleCompletePortalStep(sessionJob, 'email_studio', session)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50"
                    >
                      {markingAppliedAction === 'email_studio' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Mail className="w-3.5 h-3.5" />
                      )}
                      {markingAppliedAction === 'email_studio'
                        ? 'Opening CV & Email Studio...'
                        : 'Mark Applied → Generate CV & Send Email'}
                    </button>
                    <button
                      type="button"
                      disabled={markingAppliedAction !== null}
                      onClick={() => void handleCompletePortalStep(sessionJob, 'followup', session)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#15803D] rounded-md hover:bg-[#166534] disabled:opacity-50"
                    >
                      {markingAppliedAction === 'followup' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      )}
                      {markingAppliedAction === 'followup'
                        ? 'Moving to Follow-Up...'
                        : 'Skip Email → Move to Follow-Up'}
                    </button>
                    {nextPortalJob && (
                      <button
                        type="button"
                        disabled={markingAppliedAction !== null}
                        onClick={() => void handleLaunchPortalApply(nextPortalJob)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#BBF7D0] rounded-md hover:bg-[#F8F9FA] disabled:opacity-50"
                      >
                        Next Role
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* LIVE CLICKABLE CHROMIUM SCREENSHOT */}
            <div className="relative bg-[#0F172A] aspect-[1280/760] w-full overflow-hidden select-none">
              {session.screenshotDataUrl ? (
                <>
                  <img
                    ref={imgRef}
                    src={session.screenshotDataUrl}
                    alt={session.pageTitle || 'Live Chromium Browser Screen'}
                    onClick={(e) => void handleViewportClick(e)}
                    className={`w-full h-full object-contain cursor-crosshair ${
                      interacting ? 'opacity-80' : 'opacity-100'
                    } transition-opacity`}
                  />
                  {clickRipple && (
                    <span
                      className="pointer-events-none absolute w-6 h-6 -ml-3 -mt-3 rounded-full border-2 border-[#38BDF8] bg-[#38BDF8]/30 animate-ping"
                      style={{ left: `${clickRipple.xPct}%`, top: `${clickRipple.yPct}%` }}
                    />
                  )}
                </>
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-xs text-[#94A3B8]">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>Rendering live browser viewport...</span>
                </div>
              )}

              <div className="absolute bottom-2.5 left-2.5 px-2.5 py-1 rounded bg-black/70 text-[11px] text-white/90 flex items-center gap-1.5 pointer-events-none">
                <MousePointerClick className="w-3 h-3 text-[#38BDF8]" />
                <span>Click anywhere on screen to interact directly</span>
              </div>
            </div>

            {/* REMOTE KEYBOARD / OTP / CV UPLOAD BAR */}
            <div className="p-3 bg-[#F8F9FA] border-t border-[#E4E4E7] flex flex-wrap items-center gap-2">
              <div className="flex-1 min-w-[200px] flex items-center gap-1.5">
                <input
                  type={sensitiveTyping ? 'password' : 'text'}
                  value={typeInput}
                  onChange={(e) => setTypeInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSendTypedInput(true);
                    }
                  }}
                  placeholder={
                    sensitiveTyping
                      ? 'Type password / OTP (never logged or saved)...'
                      : 'Click an input on screen, then type here...'
                  }
                  className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-[#E4E4E7] rounded-md text-[#18181B]"
                />
                <button
                  type="button"
                  disabled={interacting || !typeInput}
                  onClick={() => void handleSendTypedInput(false)}
                  className="px-2.5 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F1F5F9] disabled:opacity-40"
                >
                  Type
                </button>
                <button
                  type="button"
                  disabled={interacting || !typeInput}
                  onClick={() => void handleSendTypedInput(true)}
                  title="Type and press Enter"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-40"
                >
                  <CornerDownLeft className="w-3 h-3" />
                  Enter
                </button>
              </div>

              <label className="inline-flex items-center gap-1.5 text-[11px] text-[#52525B] cursor-pointer px-2 py-1 bg-white border border-[#E4E4E7] rounded-md">
                <input
                  type="checkbox"
                  checked={sensitiveTyping}
                  onChange={(e) => setSensitiveTyping(e.target.checked)}
                  className="rounded border-[#D4D4D8]"
                />
                <KeyRound className="w-3 h-3 text-[#71717A]" />
                <span>Protected OTP/Pass</span>
              </label>

              {session.mode === 'job_apply' && (
                <button
                  type="button"
                  disabled={interacting}
                  onClick={() => void handleSimpleBrowserAction({ type: 'upload_cv' })}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F1F5F9] disabled:opacity-40"
                >
                  <FileUp className="w-3.5 h-3.5" />
                  Attach CV PDF
                </button>
              )}

              {sanitizeSafeHttpUrl(session.currentUrl) && (
                <a
                  href={sanitizeSafeHttpUrl(session.currentUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-[#52525B] bg-white border border-[#E4E4E7] rounded-md hover:text-[#18181B]"
                >
                  Open Tab
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>

          {/* RIGHT 4 COLS: Agent Reasoning & Action Log */}
          <div className="lg:col-span-4 bg-white border border-[#E4E4E7] rounded-lg flex flex-col max-h-[680px]">
            <div className="px-4 py-3 border-b border-[#E4E4E7] flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[#18181B]">Agent Thought &amp; Action Trace</div>
                <div className="text-[11px] text-[#71717A] font-mono tabular-nums">
                  Step {session.stepCount} / {session.maxSteps}
                  {session.cvAttached ? ' · CV Attached' : ''}
                </div>
              </div>
              <button
                type="button"
                title="Refresh screenshot"
                onClick={async () => {
                  try {
                    const snap = await pipelineApi.getAgentSession(session.sessionId);
                    setSession(snap);
                  } catch {
                    // ignore
                  }
                }}
                className="p-1.5 text-[#71717A] hover:text-[#18181B]"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Session Summary Metadata */}
            <div className="px-4 py-2.5 bg-[#F8F9FA] border-b border-[#E4E4E7] text-[11px] text-[#52525B] space-y-1">
              <div className="font-medium text-[#18181B] truncate">
                {session.company ? `${session.company} — ${session.jobTitle}` : session.pageTitle || 'Web Task'}
              </div>
              <div className="line-clamp-2 text-[#52525B]">{session.goal}</div>
              {(session.discoveredEmail || session.discoveredPhone) && (
                <div className="pt-1 flex flex-wrap gap-2 font-mono text-[11px] text-[#15803D]">
                  {session.discoveredEmail && <span>Email: {session.discoveredEmail}</span>}
                  {session.discoveredPhone && <span>Phone: {session.discoveredPhone}</span>}
                </div>
              )}
            </div>

            {/* Chronological Step Trace */}
            <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5">
              {session.steps.length === 0 ? (
                <div className="text-xs text-[#71717A] py-6 text-center">Starting agent execution...</div>
              ) : (
                session.steps
                  .slice()
                  .reverse()
                  .map((step) => (
                    <div
                      key={step.id}
                      className="p-2.5 rounded-md border border-[#E4E4E7] bg-[#F8F9FA] space-y-1 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] font-semibold uppercase tracking-wide text-[#0F172A]">
                          #{step.step} · {step.actionType}
                        </span>
                        <span
                          className={`text-[10px] font-medium ${
                            step.status === 'error'
                              ? 'text-[#B91C1C]'
                              : step.status === 'paused'
                                ? 'text-[#B45309]'
                                : 'text-[#15803D]'
                          }`}
                        >
                          {step.status}
                        </span>
                      </div>
                      <p className="text-[#18181B] leading-snug">{step.thought}</p>
                      <div className="text-[11px] text-[#71717A] font-mono truncate">{step.actionDetail}</div>
                    </div>
                  ))
              )}
            </div>

            {/* 2-Step Completion Footer for Job Apply Mode */}
            {session.mode === 'job_apply' && sessionJob && (
              <div className="p-3 border-t border-[#E4E4E7] bg-[#F8F9FA] space-y-2">
                <button
                  type="button"
                  disabled={markingAppliedAction !== null}
                  onClick={() => void handleCompletePortalStep(sessionJob, 'email_studio', session)}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50"
                >
                  {markingAppliedAction === 'email_studio' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Mail className="w-3.5 h-3.5" />
                  )}
                  {markingAppliedAction === 'email_studio'
                    ? 'Opening CV & Email Studio...'
                    : 'Mark Applied → Generate CV & Send Email'}
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={markingAppliedAction !== null}
                    onClick={() => void handleCompletePortalStep(sessionJob, 'followup', session)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#15803D] rounded-md hover:bg-[#166534] disabled:opacity-50"
                  >
                    {markingAppliedAction === 'followup' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    )}
                    {markingAppliedAction === 'followup' ? 'Moving...' : 'Skip Email → Follow-Up'}
                  </button>
                  {nextPortalJob && (
                    <button
                      type="button"
                      disabled={markingAppliedAction !== null}
                      onClick={() => void handleLaunchPortalApply(nextPortalJob)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F1F5F9] disabled:opacity-50"
                    >
                      Next
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Empty Ready State with clear explanation of Priority-1 vs Priority-2 & Portal Login Handling */
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[
            {
              step: 'Priority 1 · Direct HR Email',
              title: 'Automatic Email Dispatch First',
              body: 'Whenever a company HR email is available (or discovered behind JS on the live portal), A&I sends your tailored CV PDF and cover letter directly via SMTP.',
            },
            {
              step: 'Priority 2 · Live Browser Agent',
              title: 'Portal Navigation & CV Upload',
              body: 'When no HR email exists, the Chromium agent opens the LinkedIn, Shine, Apna, Internshala, or company portal URL, fills your verified details, attaches your tailored CV PDF, and pauses for your Submit permission.',
            },
            {
              step: 'Human-in-the-Loop Control',
              title: 'One-Time Login, OTP & Permission Gate',
              body: 'If a portal asks for your account password, mobile OTP, or CAPTCHA, the agent pauses cleanly—click directly on the live browser screen once to sign in and your session stays active for remaining queued roles.',
            },
          ].map((card) => (
            <div key={card.step} className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-2">
              <div className="text-[11px] font-mono font-semibold text-[#71717A] uppercase tracking-wide">
                {card.step}
              </div>
              <div className="text-sm font-semibold text-[#18181B]">{card.title}</div>
              <p className="text-xs text-[#52525B] leading-relaxed">{card.body}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
