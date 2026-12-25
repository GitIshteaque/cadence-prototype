import { useCallback, useEffect, useRef, useState } from 'react';
import {
  pipelineApi,
  type AgentSessionSnapshot,
  type LlmUsageSnapshot,
  type MasterRunReportJobItem,
} from '../lib/pipelineApi';
import type {
  CandidateProfile,
  FollowUpRecord,
  JobApplication,
  TailoredPackage,
  WorkspaceSettings,
} from '../types/cadence';

export type AutoApplyPhase =
  | 'idle'
  | 'drafting_cv'
  | 'portal_apply'
  | 'otp_needed'
  | 'finding_email'
  | 'sending_email'
  | 'done';

export interface AutoApplyBanner {
  tone: 'success' | 'info' | 'error';
  text: string;
}

export interface JobRunOutcome {
  status: 'applied' | 'skipped' | 'qualification_skipped' | 'suspicion_skipped' | 'auto_removed' | 'flagged' | 'failed';
  reason: string;
  portalConfirmed?: boolean;
  emailSent?: boolean;
  timestamp: number;
}

export interface AutoApplyLogEntry {
  id: string;
  timestamp: string;
  jobId: string;
  company: string;
  title: string;
  portalConfirmed: boolean;
  portalProof: string;
  emailSent: boolean;
  emailFrom?: string;
  toEmail?: string;
  emailMessageId?: string;
  emailError?: string;
  status:
    | 'portal_and_email'
    | 'portal_only'
    | 'email_only'
    | 'qualification_skipped'
    | 'suspicion_skipped'
    | 'auto_removed'
    | 'flagged'
    | 'failed'
    | 'skipped';
  message: string;
}

interface UseAutoApplyEngineParams {
  profile: CandidateProfile | null;
  profileReady: boolean;
  settings: WorkspaceSettings;
  accountEmail: string;
  followUpRecords: Record<string, FollowUpRecord>;
  onSaveTailoredPackage: (job: JobApplication, pkg: TailoredPackage, clearReview?: boolean) => Promise<void>;
  onCompleteApplication: (
    job: JobApplication,
    result: {
      portalApplied: boolean;
      portalName?: string;
      emailSent: boolean;
      emailFrom?: string;
      toEmail?: string;
      emailMessageId?: string;
      emailError?: string;
      discoveredPhone?: string;
      currentUrl?: string;
    }
  ) => Promise<void>;
  onAutoRemoveDeadEndJob?: (job: JobApplication, reason: string) => Promise<void>;
  onFlagManualJob?: (job: JobApplication, reason: string, screenshotDataUrl?: string) => Promise<void>;
  onMasterMemoryUpdated?: () => void;
}

export function isSupportedChromiumPortalUrl(url?: string): boolean {
  if (!url || !url.trim()) return false;
  const low = url.toLowerCase();
  return low.includes('linkedin.com') || low.includes('naukri.com') || low.includes('apna.co');
}

function getFriendlyPortalName(url?: string): string {
  if (!url) return 'Direct Outreach';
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

function buildDeterministicTailoredPackage(
  profile: CandidateProfile,
  job: JobApplication
): TailoredPackage {
  const fullName = (profile.fullName || 'Candidate').trim();
  const headline = (profile.headline || job.title || 'Applicant').trim();
  const contactParts = [profile.email, profile.phone, profile.location].filter((v) => v && v.trim());
  const todayStr = new Date().toISOString().slice(0, 10);
  const topSkills = profile.skills.filter(Boolean).slice(0, 8);
  const company = job.company || 'Hiring Team';
  const role = job.title || 'this position';

  return {
    cv: {
      fullName,
      headline,
      contactLine: contactParts.join(' · '),
      summary:
        profile.summary?.trim() ||
        `Motivated ${headline} with hands-on skills in ${topSkills.slice(0, 4).join(', ') || 'client operations and communication'}, applying for ${role} at ${company}.`,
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
      date: todayStr,
      recipientLine: `Hiring Team — ${company}`,
      salutation: `Dear ${company} Hiring Team,`,
      opening: `I am writing to express my strong interest in the ${role} opportunity at ${company}. My verified experience and core strengths in ${topSkills.slice(0, 4).join(', ') || 'customer servicing and operations'} align well with your team's needs.`,
      bodyParagraphs: [
        profile.summary?.trim() ||
          `I bring practical experience in delivering responsive support, managing stakeholder communication, and executing daily operational responsibilities reliably.`,
        `I have attached my tailored CV for your review and would welcome the opportunity to discuss how I can contribute immediately to ${company}.`,
      ],
      closing: `Thank you for your time and consideration. I look forward to speaking with you.`,
      signOff: 'Best regards,',
    },
    tailoringNotes: [`Verified CV profile tailored directly for ${role} at ${company}.`],
    revisionCount: 0,
    generatedAt: new Date().toISOString(),
  };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logStorageKey(email: string): string {
  return `ai_career_apply_log_v1:${(email || 'guest').trim().toLowerCase()}`;
}

function loadSavedLog(email: string): AutoApplyLogEntry[] {
  try {
    const raw = window.sessionStorage.getItem(logStorageKey(email));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AutoApplyLogEntry[]).slice(0, 30) : [];
  } catch {
    return [];
  }
}

export function useAutoApplyEngine(params: UseAutoApplyEngineParams) {
  const {
    profile,
    profileReady,
    settings,
    accountEmail,
    followUpRecords,
    onSaveTailoredPackage,
    onCompleteApplication,
    onAutoRemoveDeadEndJob,
    onFlagManualJob,
    onMasterMemoryUpdated,
  } = params;

  const [isRunning, setIsRunning] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [activeJob, setActiveJob] = useState<JobApplication | null>(null);
  const [phase, setPhase] = useState<AutoApplyPhase>('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const [progress, setProgress] = useState({ completed: 0, total: 0 });
  const [queuedRunIds, setQueuedRunIds] = useState<string[]>([]);
  const [activeSession, setActiveSession] = useState<AgentSessionSnapshot | null>(null);
  const [liveViewOpen, setLiveViewOpen] = useState(false);
  const [otpModalOpen, setOtpModalOpen] = useState(false);
  const [modalBusy, setModalBusy] = useState(false);
  const [savingCookies, setSavingCookies] = useState(false);
  const [cookieSavedMessage, setCookieSavedMessage] = useState<string | null>(null);
  const [banner, setBanner] = useState<AutoApplyBanner | null>(null);
  const [interactionError, setInteractionError] = useState<string | null>(null);
  const [llmUsage, setLlmUsage] = useState<LlmUsageSnapshot | null>(null);
  const [jobOutcomes, setJobOutcomes] = useState<Record<string, JobRunOutcome>>({});
  const [activityLog, setActivityLog] = useState<AutoApplyLogEntry[]>(() => loadSavedLog(accountEmail));

  const runningRef = useRef(false);
  const pausedRef = useRef(false);
  const stopRef = useRef(false);
  const forceStopRef = useRef(false);
  const activeJobIdRef = useRef<string | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const pendingRunQueueRef = useRef<JobApplication[]>([]);
  const manualDecisionRef = useRef<'none' | 'mark_portal_done' | 'skip_job'>('none');

  // Reload per-user log when account changes
  useEffect(() => {
    setActivityLog(loadSavedLog(accountEmail));
  }, [accountEmail]);

  const appendActivityLog = useCallback((entry: AutoApplyLogEntry) => {
    setActivityLog((prev) => {
      const top = prev[0];
      if (
        top &&
        top.jobId === entry.jobId &&
        top.status === entry.status &&
        top.message === entry.message &&
        top.timestamp === entry.timestamp
      ) {
        return prev;
      }
      const next = [entry, ...prev].slice(0, 30);
      try {
        window.sessionStorage.setItem(logStorageKey(latestRef.current.accountEmail), JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, []);

  const clearActivityLog = useCallback(() => {
    setActivityLog([]);
    try {
      window.sessionStorage.removeItem(logStorageKey(latestRef.current.accountEmail));
    } catch {
      // ignore
    }
  }, []);

  const clearAllQueueHistory = useCallback(() => {
    clearActivityLog();
    setJobOutcomes({});
    setBanner(null);
  }, [clearActivityLog]);

  useEffect(() => {
    if (!isRunning) return;
    let cancelled = false;
    const pollLlm = () => {
      void pipelineApi
        .getLlmUsage()
        .then(({ data }) => {
          if (!cancelled) setLlmUsage(data);
        })
        .catch(() => undefined);
    };
    pollLlm();
    const timer = window.setInterval(pollLlm, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isRunning]);

  // Keep latest callbacks/settings in refs so async loop never reads stale state
  const latestRef = useRef({
    profile,
    profileReady,
    settings,
    accountEmail,
    followUpRecords,
    onSaveTailoredPackage,
    onCompleteApplication,
    onAutoRemoveDeadEndJob,
    onFlagManualJob,
    onMasterMemoryUpdated,
  });
  latestRef.current = {
    profile,
    profileReady,
    settings,
    accountEmail,
    followUpRecords,
    onSaveTailoredPackage,
    onCompleteApplication,
    onAutoRemoveDeadEndJob,
    onFlagManualJob,
    onMasterMemoryUpdated,
  };

  useEffect(() => {
    return () => {
      stopRef.current = true;
      forceStopRef.current = true;
    };
  }, []);

  const waitWhilePaused = useCallback(async () => {
    while (pausedRef.current && !stopRef.current && !forceStopRef.current) {
      await sleep(250);
    }
  }, []);

  const runSingleJob = useCallback(
    async (
      job: JobApplication,
      connectedPortalNames: string[],
      autoRemoveDeadEndsEnabled: boolean,
      enforceQualificationEnabled: boolean
    ): Promise<{
      outcome:
        | 'applied'
        | 'skipped'
        | 'qualification_skipped'
        | 'suspicion_skipped'
        | 'auto_removed'
        | 'flagged'
        | 'stopped'
        | 'failed';
      reason: string;
      qualificationNote: string;
      portalConfirmed: boolean;
      portalProof: string;
      portalName: string;
      emailSent: boolean;
      emailFrom?: string;
      toEmail?: string;
      emailMessageId?: string;
      emailError?: string;
      draftNote?: string;
    }> => {
      const ctx = latestRef.current;
      const portalLabel = getFriendlyPortalName(job.sourceUrl);
      if (!ctx.profile) {
        return {
          outcome: 'failed',
          reason: 'Candidate profile is not loaded yet.',
          qualificationNote: 'Not checked',
          portalConfirmed: false,
          portalProof: '',
          portalName: portalLabel,
          emailSent: false,
        };
      }

      manualDecisionRef.current = 'none';
      activeJobIdRef.current = job.id;
      activeSessionIdRef.current = null;
      setActiveSession(null);
      setOtpModalOpen(false);
      setActiveJob(job);
      setCookieSavedMessage(null);

      // -1. PRE-FLIGHT CV QUALIFICATION GATE: never waste Chromium time or HR emails on mismatched experience requirements!
      let qualificationNote = 'Meets role requirements';
      if (enforceQualificationEnabled && ctx.profileReady) {
        try {
          const { data: qual } = await pipelineApi.checkJobQualification({
            profile: ctx.profile,
            jobTitle: job.title,
            jobDescription: job.description,
            requirements: job.requirements,
          });
          qualificationNote = qual.shortLabel || qual.reason;
          if (!qual.qualified) {
            setStatusMessage(`Skipping ${job.company} (${qual.shortLabel})...`);
            await ctx.onAutoRemoveDeadEndJob?.(job, qual.reason);
            await pipelineApi
              .recordMasterEvent({
                eventType: 'qualification_skipped',
                company: job.company,
                title: job.title,
                url: job.sourceUrl,
                detail: qual.reason,
              })
              .catch(() => undefined);
            ctx.onMasterMemoryUpdated?.();
            return {
              outcome: 'qualification_skipped',
              reason: qual.reason,
              qualificationNote: qual.shortLabel,
              portalConfirmed: false,
              portalProof: '',
              portalName: portalLabel,
              emailSent: false,
            };
          }
        } catch {
          // continue cleanly if offline
        }
      }

      // 0. PRE-FLIGHT MASTER AGENT DECISION: consult learned rules & domain memory before opening Chromium
      let masterDecision: 'portal_and_email' | 'email_only_bypass' | 'auto_remove' = 'portal_and_email';
      let masterDecisionReason = '';
      try {
        const { data: decision } = await pipelineApi.decideMasterJob({
          url: job.sourceUrl,
          company: job.company,
          title: job.title,
          hasContactEmail: Boolean(job.contactEmail?.trim()),
          connectedPortals: connectedPortalNames,
        });
        masterDecision = decision.decision;
        masterDecisionReason = decision.reason;
      } catch {
        // Safe fallback: proceed normally
      }

      if (masterDecision === 'auto_remove') {
        setStatusMessage(`Master Agent auto-removing dead-end job (${job.company})...`);
        await ctx.onAutoRemoveDeadEndJob?.(job, masterDecisionReason);
        await pipelineApi
          .recordMasterEvent({
            eventType: 'auto_removed',
            company: job.company,
            title: job.title,
            url: job.sourceUrl,
            detail: masterDecisionReason,
          })
          .catch(() => undefined);
        ctx.onMasterMemoryUpdated?.();
        return {
          outcome: 'auto_removed',
          reason: masterDecisionReason,
          qualificationNote,
          portalConfirmed: false,
          portalProof: '',
          portalName: portalLabel,
          emailSent: false,
        };
      }

      // 1. Ensure tailored CV & cover letter are ALWAYS available (with deterministic fallback if LLM draft times out!)
      let pkg: TailoredPackage | null = job.tailoredPackage || null;
      let draftNote = '';
      if (!pkg && ctx.profileReady) {
        setPhase('drafting_cv');
        setStatusMessage(`Preparing tailored CV for ${job.company}...`);
        try {
          const { data } = await pipelineApi.draftPackage(ctx.profile, job, job.evaluation);
          pkg = data;
          await ctx.onSaveTailoredPackage(job, data, false);
        } catch (draftErr) {
          draftNote =
            draftErr instanceof Error
              ? `Tailored draft fallback used (${draftErr.message})`
              : 'Tailored draft fallback used';
          pkg = buildDeterministicTailoredPackage(ctx.profile, job);
          await ctx.onSaveTailoredPackage(job, pkg, false).catch(() => undefined);
        }
      }
      if (!pkg) {
        pkg = buildDeterministicTailoredPackage(ctx.profile, job);
      }

      if (stopRef.current || forceStopRef.current) {
        return { outcome: 'stopped', reason: 'Stopped by user.', qualificationNote, portalConfirmed: false, portalProof: '', portalName: portalLabel, emailSent: false };
      }
      await waitWhilePaused();
      if (stopRef.current || forceStopRef.current) {
        return { outcome: 'stopped', reason: 'Stopped by user.', qualificationNote, portalConfirmed: false, portalProof: '', portalName: portalLabel, emailSent: false };
      }

      const existingRec = ctx.followUpRecords[job.id];
      let portalApplied = Boolean(existingRec?.portalApplied);
      let portalProof = portalApplied ? 'Previously confirmed on portal' : '';
      let discoveredEmail = (job.contactEmail || '').trim();
      let discoveredPhone = (job.contactPhone || '').trim();
      let finalUrl = job.sourceUrl || '';
      let portalFailureReason = '';
      let lastSessionScreenshot = '';
      let hitWafOrSignupWall = masterDecision === 'email_only_bypass';

      // 2. STEP 1: Live Visible Background Portal Apply
      // Strictly restricted to LinkedIn, Naukri, and Apna; all external websites skip Chromium and route via HR email -> Flag!
      const hasPortalUrl = Boolean(job.sourceUrl && /^https?:\/\//i.test(job.sourceUrl.trim()));
      const supportedChromiumPortal = isSupportedChromiumPortalUrl(job.sourceUrl);
      if (!supportedChromiumPortal && hasPortalUrl && !portalApplied) {
        portalFailureReason = `${portalLabel} is an external website (Chromium auto-apply runs only on LinkedIn, Naukri, and Apna) — routing via HR email.`;
        setStatusMessage(`Skipping Chromium for external site (${portalLabel}) — checking HR email for ${job.company}...`);
      } else if (masterDecision === 'email_only_bypass' && !portalApplied) {
        portalFailureReason = masterDecisionReason || 'Master Agent bypassed blocked portal form straight to HR email.';
        setStatusMessage(`Master Agent bypassed portal wall for ${job.company} — checking HR email...`);
      } else if (hasPortalUrl && supportedChromiumPortal && !portalApplied) {
        setPhase('portal_apply');
        setStatusMessage(`Opening ${job.company} (${portalLabel}) in Chromium with saved cookies...`);

        try {
          const { data: started } = await pipelineApi.startAgentSession({
            url: job.sourceUrl.trim(),
            mode: 'job_apply',
            job,
            profile: ctx.profile,
            tailoredPackage: pkg,
            accountEmail: ctx.accountEmail,
            autoApproveSubmit: true,
            handsFreeAutoAdvance: true,
          });
          activeSessionIdRef.current = started.sessionId;
          setActiveSession(started);

          let current = started;
          let pollCount = 0;
          let consecutivePollErrors = 0;

          while (pollCount < 220 && !forceStopRef.current) {
            if (stopRef.current) {
              await pipelineApi.stopAgentSession(current.sessionId).catch(() => undefined);
              await pipelineApi.closeAgentSession(current.sessionId).catch(() => undefined);
              activeSessionIdRef.current = null;
              setActiveSession(null);
              setOtpModalOpen(false);
              return { outcome: 'stopped', reason: 'Stopped by user.', qualificationNote, portalConfirmed: false, portalProof: '', portalName: portalLabel, emailSent: false };
            }

            const decision = ((): 'none' | 'mark_portal_done' | 'skip_job' => manualDecisionRef.current)();
            if (decision === 'skip_job') {
              await pipelineApi.closeAgentSession(current.sessionId).catch(() => undefined);
              activeSessionIdRef.current = null;
              setActiveSession(null);
              setOtpModalOpen(false);
              await pipelineApi
                .recordMasterEvent({
                  eventType: 'user_skipped',
                  company: job.company,
                  title: job.title,
                  url: current.currentUrl || job.sourceUrl,
                  detail: 'User skipped this portal during live auto-apply.',
                })
                .catch(() => undefined);
              ctx.onMasterMemoryUpdated?.();
              return { outcome: 'skipped', reason: 'Skipped by user.', qualificationNote, portalConfirmed: false, portalProof: '', portalName: portalLabel, emailSent: false };
            }

            if (decision === 'mark_portal_done') {
              portalApplied = true;
              portalProof = 'Manually confirmed on live Chromium screen';
              if (current.discoveredEmail) discoveredEmail = current.discoveredEmail;
              if (current.discoveredPhone) discoveredPhone = current.discoveredPhone;
              if (current.currentUrl) finalUrl = current.currentUrl;
              await pipelineApi.closeAgentSession(current.sessionId).catch(() => undefined);
              activeSessionIdRef.current = null;
              setActiveSession(null);
              setOtpModalOpen(false);
              await pipelineApi
                .recordMasterEvent({
                  eventType: 'user_marked_done',
                  company: job.company,
                  title: job.title,
                  url: finalUrl || job.sourceUrl,
                  detail: portalProof,
                })
                .catch(() => undefined);
              ctx.onMasterMemoryUpdated?.();
              break;
            }

            if (current.status === 'completed') {
              portalApplied = true;
              portalProof = current.finalSummary || 'Portal confirmed submission';
              if (current.discoveredEmail) discoveredEmail = current.discoveredEmail;
              if (current.discoveredPhone) discoveredPhone = current.discoveredPhone;
              if (current.currentUrl) finalUrl = current.currentUrl;
              await pipelineApi.closeAgentSession(current.sessionId).catch(() => undefined);
              activeSessionIdRef.current = null;
              setActiveSession(null);
              setOtpModalOpen(false);
              await pipelineApi
                .recordMasterEvent({
                  eventType: 'portal_applied',
                  company: job.company,
                  title: job.title,
                  url: finalUrl || job.sourceUrl,
                  detail: portalProof,
                })
                .catch(() => undefined);
              ctx.onMasterMemoryUpdated?.();
              break;
            }

            if (current.status === 'error' || current.status === 'stopped') {
              const lastStep = current.steps[current.steps.length - 1];
              portalFailureReason =
                current.errorMessage ||
                lastStep?.thought ||
                lastStep?.actionDetail ||
                `Portal session ended (${current.status}).`;
              if (current.discoveredEmail) discoveredEmail = current.discoveredEmail;
              if (current.discoveredPhone) discoveredPhone = current.discoveredPhone;
              if (current.currentUrl) finalUrl = current.currentUrl;
              if (current.screenshotDataUrl) lastSessionScreenshot = current.screenshotDataUrl;

              const lowerErr = portalFailureReason.toLowerCase();

              // Clean auto-skip for Screenshot 2 ("Report suspicious jobs" / closed postings) — move immediately to next job!
              if (lowerErr.includes('skip_suspicion_notice')) {
                const cleanSus = portalFailureReason.replace(/^SKIP_SUSPICION_NOTICE:\s*/i, '');
                await pipelineApi.closeAgentSession(current.sessionId).catch(() => undefined);
                activeSessionIdRef.current = null;
                setActiveSession(null);
                setOtpModalOpen(false);
                await ctx.onAutoRemoveDeadEndJob?.(job, cleanSus);
                await pipelineApi
                  .recordMasterEvent({
                    eventType: 'suspicion_skipped',
                    company: job.company,
                    title: job.title,
                    url: current.currentUrl || job.sourceUrl,
                    detail: cleanSus,
                  })
                  .catch(() => undefined);
                ctx.onMasterMemoryUpdated?.();
                return {
                  outcome: 'suspicion_skipped',
                  reason: cleanSus,
                  qualificationNote,
                  portalConfirmed: false,
                  portalProof: '',
                  portalName: portalLabel,
                  emailSent: false,
                };
              }

              // Clean auto-skip for Live-Page Qualification Mismatch (e.g. "Experience: Minimum 1 Year" when CV has less)
              if (lowerErr.includes('skip_qualification_mismatch')) {
                const cleanQual = portalFailureReason.replace(/^SKIP_QUALIFICATION_MISMATCH:\s*/i, '');
                await pipelineApi.closeAgentSession(current.sessionId).catch(() => undefined);
                activeSessionIdRef.current = null;
                setActiveSession(null);
                setOtpModalOpen(false);
                await ctx.onAutoRemoveDeadEndJob?.(job, cleanQual);
                await pipelineApi
                  .recordMasterEvent({
                    eventType: 'qualification_skipped',
                    company: job.company,
                    title: job.title,
                    url: current.currentUrl || job.sourceUrl,
                    detail: cleanQual,
                  })
                  .catch(() => undefined);
                ctx.onMasterMemoryUpdated?.();
                return {
                  outcome: 'qualification_skipped',
                  reason: cleanQual,
                  qualificationNote: cleanQual,
                  portalConfirmed: false,
                  portalProof: '',
                  portalName: portalLabel,
                  emailSent: false,
                };
              }

              // Master Agent automatically learns from firewall blocks & unconnected external signup walls
              if (lowerErr.includes('signup_wall_unconnected')) {
                hitWafOrSignupWall = true;
                await pipelineApi
                  .recordMasterEvent({
                    eventType: 'signup_wall',
                    company: job.company,
                    title: job.title,
                    url: current.currentUrl || job.sourceUrl,
                    detail: portalFailureReason.replace(/^SIGNUP_WALL_UNCONNECTED:\s*/i, ''),
                  })
                  .catch(() => undefined);
                ctx.onMasterMemoryUpdated?.();
              } else if (
                lowerErr.includes('access denied') ||
                lowerErr.includes('firewall') ||
                lowerErr.includes('blocked automated') ||
                lowerErr.includes('akamai')
              ) {
                hitWafOrSignupWall = true;
                await pipelineApi
                  .recordMasterEvent({
                    eventType: 'waf_blocked',
                    company: job.company,
                    title: job.title,
                    url: current.currentUrl || job.sourceUrl,
                    detail: portalFailureReason,
                  })
                  .catch(() => undefined);
                ctx.onMasterMemoryUpdated?.();
              }

              await pipelineApi.closeAgentSession(current.sessionId).catch(() => undefined);
              activeSessionIdRef.current = null;
              setActiveSession(null);
              setOtpModalOpen(false);
              break;
            }

            if (current.status === 'awaiting_human' || current.status === 'awaiting_permission') {
              setPhase('otp_needed');
              setStatusMessage(
                current.pendingAction?.message ||
                  `Action needed on ${job.company} portal screen.`
              );
              setLiveViewOpen(true);
              setOtpModalOpen(true);
            } else {
              setOtpModalOpen(false);
              setPhase('portal_apply');
              const lastStep = current.steps[current.steps.length - 1];
              setStatusMessage(
                lastStep?.actionDetail
                  ? `Step ${current.stepCount}: ${lastStep.actionDetail}`
                  : `Working on ${job.company} application...`
              );
            }

            await sleep(900);
            pollCount += 1;

            if (forceStopRef.current || stopRef.current) continue;
            try {
              current = await pipelineApi.getAgentSession(current.sessionId);
              consecutivePollErrors = 0;
              setActiveSession(current);
            } catch (pollErr) {
              const errMsg =
                pollErr instanceof Error ? pollErr.message : 'Lost connection to Chromium session.';
              const isSessionGone = /not found|closed|404/i.test(errMsg);
              consecutivePollErrors += 1;
              if (!isSessionGone && consecutivePollErrors < 3) {
                await sleep(1100);
                continue;
              }
              portalFailureReason = errMsg;
              break;
            }
          }
        } catch (startErr) {
          portalFailureReason =
            startErr instanceof Error ? startErr.message : 'Could not open job portal in Chromium.';
          activeSessionIdRef.current = null;
          setActiveSession(null);
          setOtpModalOpen(false);
        }
      } else if (!hasPortalUrl && !portalApplied) {
        portalFailureReason = 'No direct job portal URL was attached to this posting.';
      }

      if (stopRef.current || forceStopRef.current) {
        return { outcome: 'stopped', reason: 'Stopped by user.', qualificationNote, portalConfirmed: portalApplied, portalProof, portalName: portalLabel, emailSent: false };
      }
      await waitWhilePaused();
      if (stopRef.current || forceStopRef.current) {
        return { outcome: 'stopped', reason: 'Stopped by user.', qualificationNote, portalConfirmed: portalApplied, portalProof, portalName: portalLabel, emailSent: false };
      }

      // 3. STEP 2 (Two-Step Verification): Automatic HR Email Lookup + Formal Tailored CV Dispatch
      if (!discoveredEmail) {
        setPhase('finding_email');
        setStatusMessage(`Step 2: Checking official HR email for ${job.company}...`);
        try {
          const { data: contact } = await pipelineApi.findContact({
            company: job.company,
            title: job.title,
            sourceUrl: job.sourceUrl,
            description: job.description,
            location: job.location,
          });
          if (contact.contactEmail) discoveredEmail = contact.contactEmail.trim();
          if (!discoveredPhone && contact.contactPhone) {
            discoveredPhone = contact.contactPhone.trim();
          }
        } catch {
          // Safe fallback: no HR email found
        }
      }

      if (stopRef.current || forceStopRef.current) {
        return { outcome: 'stopped', reason: 'Stopped by user.', qualificationNote, portalConfirmed: portalApplied, portalProof, portalName: portalLabel, emailSent: false };
      }

      let emailSent = Boolean(existingRec?.emailSent);
      let emailFrom = existingRec?.emailFrom || '';
      let emailMessageId = existingRec?.emailMessageId || '';
      let emailError = '';
      const effectivePkg = pkg || buildDeterministicTailoredPackage(ctx.profile, job);

      if (discoveredEmail && !emailSent) {
        setPhase('sending_email');
        setStatusMessage(
          portalApplied
            ? `Step 2 Verification: Emailing tailored CV to ${discoveredEmail} confirming ${portalLabel} submission...`
            : `Sending tailored CV & Cover Letter directly to ${discoveredEmail}...`
        );

        const candidateName = ctx.profile.fullName || effectivePkg.cv.fullName || 'Candidate';
        const verificationSubject = portalApplied
          ? `Application for ${job.title} (Submitted via ${portalLabel}) — ${candidateName}`
          : `Application for ${job.title} — ${candidateName}`;

        const verificationBody = portalApplied
          ? [
              effectivePkg.coverLetter.salutation || `Dear ${job.company} Hiring Team,`,
              `I have just submitted my application for the ${job.title} role via ${portalLabel}, and I am following up directly by email with my tailored CV attached for your convenience.`,
              effectivePkg.coverLetter.opening,
              ...(effectivePkg.coverLetter.bodyParagraphs || []),
              effectivePkg.coverLetter.closing,
            ]
              .map((p) => String(p || '').trim())
              .filter(Boolean)
              .join('\n\n')
          : undefined;

        try {
          const { data: sendRes } = await pipelineApi.sendEmail({
            to: discoveredEmail,
            replyTo: ctx.settings.defaultReplyToEmail || ctx.profile.email || undefined,
            subject: verificationSubject,
            customMessage: verificationBody,
            attachCv: true,
            attachCoverLetter: false,
            jobTitle: job.title,
            company: job.company,
            tailoredPackage: effectivePkg,
          });
          emailSent = Boolean(sendRes.sent);
          emailFrom = sendRes.from || '';
          emailMessageId = sendRes.messageId || '';
        } catch (err) {
          emailSent = false;
          emailError = err instanceof Error ? err.message : 'SMTP send failed';
        }
      }

      // 4. Atomically move confirmed applied roles to Follow-Ups (recording both Portal & Email verification proof!)
      if (portalApplied || emailSent) {
        if (emailSent) {
          await pipelineApi
            .recordMasterEvent({
              eventType: 'email_sent',
              company: job.company,
              title: job.title,
              url: finalUrl || job.sourceUrl,
              detail: `Sent tailored CV to ${discoveredEmail}${emailFrom ? ` from ${emailFrom}` : ''}`,
            })
            .catch(() => undefined);
          ctx.onMasterMemoryUpdated?.();
        }
        await ctx.onCompleteApplication(job, {
          portalApplied,
          portalName: portalLabel,
          emailSent,
          emailFrom: emailFrom || undefined,
          toEmail: discoveredEmail || undefined,
          emailMessageId: emailMessageId || undefined,
          emailError: emailError || undefined,
          discoveredPhone: discoveredPhone || undefined,
          currentUrl: finalUrl || undefined,
        });
        const cleanPortalReason = portalFailureReason.replace(/^SIGNUP_WALL_UNCONNECTED:\s*/i, '');
        const emailSuffix = emailSent
          ? `Step 2 HR email sent to ${discoveredEmail}${emailFrom ? ` from ${emailFrom}` : ''}.`
          : emailError
            ? `HR email to ${discoveredEmail} failed: ${emailError}`
            : !discoveredEmail
              ? 'No public HR email found for Step 2.'
              : '';
        const summary =
          portalApplied && emailSent
            ? `Applied on ${portalLabel} (${portalProof}) + ${emailSuffix}`
            : portalApplied
              ? `Applied on ${portalLabel} (${portalProof}). ${emailSuffix}`.trim()
              : `${emailSuffix} (${cleanPortalReason || 'portal bypassed automatically'})`;
        return {
          outcome: 'applied',
          reason: summary,
          qualificationNote,
          portalConfirmed: portalApplied,
          portalProof,
          portalName: portalLabel,
          emailSent,
          emailFrom: emailFrom || undefined,
          toEmail: discoveredEmail || undefined,
          emailMessageId: emailMessageId || undefined,
          emailError: emailError || undefined,
          draftNote,
        };
      }

      // 5. Hands-free flagging & auto-advance: never stall the queue!
      // Any job that couldn't be confirmed on portal AND couldn't be emailed is flagged for manual user review,
      // removed from active queue so it won't block retries, and logged for inspection.
      const cleanPortalReason = portalFailureReason
        .replace(/^(SIGNUP_WALL_UNCONNECTED|MANUAL_FLAG_NEEDED|EXTERNAL_WEBSITE_REDIRECT|EXTERNAL_WEBSITE_ONLY):\s*/i, '')
        .trim();

      const combinedReason = [
        cleanPortalReason,
        emailError
          ? `HR email to ${discoveredEmail} failed: ${emailError}`
          : !discoveredEmail
            ? 'No public HR email found.'
            : 'HR email could not be dispatched.',
        draftNote,
      ]
        .filter(Boolean)
        .join(' ');

      const flagReason = combinedReason || 'Flagged automatically for manual application check.';
      setStatusMessage(`Flagging ${job.company} for manual check and moving to next job...`);
      await ctx.onFlagManualJob?.(job, flagReason, lastSessionScreenshot || undefined);
      await pipelineApi
        .recordMasterEvent({
          eventType: 'flagged',
          company: job.company,
          title: job.title,
          url: finalUrl || job.sourceUrl,
          detail: flagReason,
        })
        .catch(() => undefined);
      ctx.onMasterMemoryUpdated?.();

      return {
        outcome: 'flagged',
        reason: flagReason,
        qualificationNote,
        portalConfirmed: false,
        portalProof: '',
        portalName: portalLabel,
        emailSent: false,
        toEmail: discoveredEmail || undefined,
        emailError: emailError || (!discoveredEmail ? 'No HR email found' : undefined),
        draftNote,
      };
    },
    [waitWhilePaused]
  );

  const startAutoApply = useCallback(
    async (targetJobs: JobApplication[]) => {
      const seenIds = new Set<string>();
      const eligible = targetJobs.filter((j) => {
        if (!j?.id || seenIds.has(j.id)) return false;
        if (j.stage === 'applied' || j.stage === 'rejected' || j.stage === 'withdrawn' || j.stage === 'signed') {
          return false;
        }
        seenIds.add(j.id);
        return true;
      });
      if (eligible.length === 0) {
        setBanner({ tone: 'info', text: 'There are no pending jobs to apply to right now.' });
        return;
      }

      // If Auto-Apply is ALREADY running, append these jobs to the live queue instead of blocking!
      if (runningRef.current) {
        const alreadyQueued = new Set(pendingRunQueueRef.current.map((j) => j.id));
        const toAdd = eligible.filter(
          (j) => j.id !== activeJobIdRef.current && !alreadyQueued.has(j.id)
        );
        if (toAdd.length > 0) {
          pendingRunQueueRef.current = [...pendingRunQueueRef.current, ...toAdd];
          setQueuedRunIds(pendingRunQueueRef.current.map((j) => j.id));
          setProgress((prev) => ({ ...prev, total: prev.total + toAdd.length }));
        }
        return;
      }

      runningRef.current = true;
      pausedRef.current = false;
      stopRef.current = false;
      forceStopRef.current = false;

      pendingRunQueueRef.current = [...eligible];
      setQueuedRunIds(eligible.map((j) => j.id));
      setIsRunning(true);
      setIsPaused(false);
      setLiveViewOpen(true);
      setBanner(null);
      setProgress({ completed: 0, total: eligible.length });

      const runStartedIso = new Date().toISOString();
      const runStartedMs = Date.now();
      const reportItems: MasterRunReportJobItem[] = [];

      let portalConfirmedCount = 0;
      let emailOnlyCount = 0;
      let qualificationSkippedCount = 0;
      let suspicionSkippedCount = 0;
      let autoRemovedCount = 0;
      let flaggedCount = 0;
      let skippedCount = 0;
      let failedCount = 0;
      let completedSoFar = 0;
      let lastFailureDetail = '';

      // Snapshot connected portals & Master Agent settings once at run start
      let connectedPortalNames: string[] = [];
      let autoRemoveDeadEndsEnabled = true;
      let enforceQualificationEnabled = true;
      try {
        const [portals, masterMem] = await Promise.all([
          pipelineApi.getAgentPortals().catch(() => []),
          pipelineApi.getMasterAgentMemory().catch(() => null),
        ]);
        connectedPortalNames = portals.filter((p) => p.connected).map((p) => p.key);
        if (masterMem?.data?.settings) {
          autoRemoveDeadEndsEnabled = Boolean(masterMem.data.settings.autoRemoveDeadEnds);
          enforceQualificationEnabled = masterMem.data.settings.enforceQualificationCheck !== false;
        }
      } catch {
        // default safe values
      }

      try {
        while (pendingRunQueueRef.current.length > 0) {
          if (stopRef.current || forceStopRef.current) break;
          await waitWhilePaused();
          if (stopRef.current || forceStopRef.current) break;

          const currentJob = pendingRunQueueRef.current.shift();
          setQueuedRunIds(pendingRunQueueRef.current.map((j) => j.id));
          if (!currentJob) break;

          const res = await runSingleJob(
            currentJob,
            connectedPortalNames,
            autoRemoveDeadEndsEnabled,
            enforceQualificationEnabled
          );
          const nowIso = new Date().toLocaleTimeString('en-IN', {
            hour: '2-digit',
            minute: '2-digit',
          });
          const portalHost = (() => {
            try {
              return currentJob.sourceUrl ? new URL(currentJob.sourceUrl).hostname.replace(/^www\./, '') : 'Direct';
            } catch {
              return 'Portal';
            }
          })();

          const runId = `run-${runStartedMs}`;
          const logDetailParts = [
            `Qualification: ${res.qualificationNote}`,
            res.portalProof ? `Portal proof: ${res.portalProof}` : '',
            res.emailSent
              ? `Email sent${res.emailFrom ? ` from ${res.emailFrom}` : ''} to ${res.toEmail || 'HR'}${res.emailMessageId ? ` (ID: ${res.emailMessageId})` : ''}`
              : res.emailError
                ? `Email error: ${res.emailError}`
                : res.toEmail
                  ? `Email not sent to ${res.toEmail}`
                  : 'No HR email found',
            res.draftNote || '',
          ]
            .filter(Boolean)
            .join(' · ');

          if (res.outcome === 'applied') {
            if (res.portalConfirmed) portalConfirmedCount += 1;
            else if (res.emailSent) emailOnlyCount += 1;

            const entryStatus =
              res.portalConfirmed && res.emailSent
                ? 'portal_and_email'
                : res.portalConfirmed
                  ? 'portal_only'
                  : 'email_only';

            reportItems.push({
              jobId: currentJob.id,
              company: currentJob.company,
              title: currentJob.title,
              portal: portalHost,
              outcome: entryStatus,
              qualificationCheck: res.qualificationNote,
              actionsTaken: res.reason,
              emailTo: res.toEmail,
            });

            setJobOutcomes((prev) => ({
              ...prev,
              [currentJob.id]: {
                status: 'applied',
                reason: res.reason,
                portalConfirmed: res.portalConfirmed,
                emailSent: res.emailSent,
                timestamp: Date.now(),
              },
            }));

            appendActivityLog({
              id: `${currentJob.id}-${Date.now()}`,
              timestamp: nowIso,
              jobId: currentJob.id,
              company: currentJob.company,
              title: currentJob.title,
              portalConfirmed: res.portalConfirmed,
              portalProof: res.portalProof,
              emailSent: res.emailSent,
              emailFrom: res.emailFrom,
              toEmail: res.toEmail,
              emailMessageId: res.emailMessageId,
              emailError: res.emailError,
              status: entryStatus,
              message: res.reason,
            });

            void pipelineApi
              .appendBackendLog({
                runId,
                category: res.portalConfirmed ? 'portal_apply' : 'email_dispatch',
                level: 'success',
                company: currentJob.company,
                title: currentJob.title,
                portal: res.portalName || portalHost,
                url: currentJob.sourceUrl,
                portalStatus: res.portalConfirmed ? 'applied' : 'bypassed',
                emailStatus: res.emailSent ? 'sent' : res.emailError ? 'failed' : res.toEmail ? 'skipped' : 'not_found',
                emailFrom: res.emailFrom,
                emailTo: res.toEmail,
                emailMessageId: res.emailMessageId,
                summary: res.reason,
                backendDetail: logDetailParts,
              })
              .catch(() => undefined);
          } else if (res.outcome === 'qualification_skipped') {
            qualificationSkippedCount += 1;
            reportItems.push({
              jobId: currentJob.id,
              company: currentJob.company,
              title: currentJob.title,
              portal: portalHost,
              outcome: 'qualification_skipped',
              qualificationCheck: res.qualificationNote,
              actionsTaken: res.reason,
            });
            setJobOutcomes((prev) => ({
              ...prev,
              [currentJob.id]: { status: 'qualification_skipped', reason: res.reason, timestamp: Date.now() },
            }));
            appendActivityLog({
              id: `${currentJob.id}-${Date.now()}`,
              timestamp: nowIso,
              jobId: currentJob.id,
              company: currentJob.company,
              title: currentJob.title,
              portalConfirmed: false,
              portalProof: '',
              emailSent: false,
              status: 'qualification_skipped',
              message: res.reason,
            });
            void pipelineApi
              .appendBackendLog({
                runId,
                category: 'qualification',
                level: 'warning',
                company: currentJob.company,
                title: currentJob.title,
                portal: res.portalName || portalHost,
                url: currentJob.sourceUrl,
                portalStatus: 'skipped',
                emailStatus: 'skipped',
                summary: res.reason,
                backendDetail: logDetailParts,
              })
              .catch(() => undefined);
          } else if (res.outcome === 'suspicion_skipped') {
            suspicionSkippedCount += 1;
            reportItems.push({
              jobId: currentJob.id,
              company: currentJob.company,
              title: currentJob.title,
              portal: portalHost,
              outcome: 'suspicion_skipped',
              qualificationCheck: res.qualificationNote,
              actionsTaken: res.reason,
            });
            setJobOutcomes((prev) => ({
              ...prev,
              [currentJob.id]: { status: 'suspicion_skipped', reason: res.reason, timestamp: Date.now() },
            }));
            appendActivityLog({
              id: `${currentJob.id}-${Date.now()}`,
              timestamp: nowIso,
              jobId: currentJob.id,
              company: currentJob.company,
              title: currentJob.title,
              portalConfirmed: false,
              portalProof: '',
              emailSent: false,
              status: 'suspicion_skipped',
              message: res.reason,
            });
            void pipelineApi
              .appendBackendLog({
                runId,
                category: 'safety_skip',
                level: 'warning',
                company: currentJob.company,
                title: currentJob.title,
                portal: res.portalName || portalHost,
                url: currentJob.sourceUrl,
                portalStatus: 'skipped',
                emailStatus: 'skipped',
                summary: res.reason,
                backendDetail: logDetailParts,
              })
              .catch(() => undefined);
          } else if (res.outcome === 'auto_removed') {
            autoRemovedCount += 1;
            reportItems.push({
              jobId: currentJob.id,
              company: currentJob.company,
              title: currentJob.title,
              portal: portalHost,
              outcome: 'auto_removed',
              qualificationCheck: res.qualificationNote,
              actionsTaken: res.reason,
            });
            setJobOutcomes((prev) => ({
              ...prev,
              [currentJob.id]: { status: 'auto_removed', reason: res.reason, timestamp: Date.now() },
            }));
            appendActivityLog({
              id: `${currentJob.id}-${Date.now()}`,
              timestamp: nowIso,
              jobId: currentJob.id,
              company: currentJob.company,
              title: currentJob.title,
              portalConfirmed: false,
              portalProof: '',
              emailSent: false,
              status: 'auto_removed',
              message: res.reason,
            });
            void pipelineApi
              .appendBackendLog({
                runId,
                category: 'master_agent',
                level: 'warning',
                company: currentJob.company,
                title: currentJob.title,
                portal: res.portalName || portalHost,
                url: currentJob.sourceUrl,
                portalStatus: 'bypassed',
                emailStatus: 'not_found',
                summary: res.reason,
                backendDetail: logDetailParts,
              })
              .catch(() => undefined);
          } else if (res.outcome === 'skipped') {
            skippedCount += 1;
            reportItems.push({
              jobId: currentJob.id,
              company: currentJob.company,
              title: currentJob.title,
              portal: portalHost,
              outcome: 'skipped',
              qualificationCheck: res.qualificationNote,
              actionsTaken: res.reason,
            });
            setJobOutcomes((prev) => ({
              ...prev,
              [currentJob.id]: { status: 'skipped', reason: res.reason, timestamp: Date.now() },
            }));
            appendActivityLog({
              id: `${currentJob.id}-${Date.now()}`,
              timestamp: nowIso,
              jobId: currentJob.id,
              company: currentJob.company,
              title: currentJob.title,
              portalConfirmed: false,
              portalProof: '',
              emailSent: false,
              status: 'skipped',
              message: res.reason,
            });
            void pipelineApi
              .appendBackendLog({
                runId,
                category: 'portal_apply',
                level: 'info',
                company: currentJob.company,
                title: currentJob.title,
                portal: res.portalName || portalHost,
                url: currentJob.sourceUrl,
                portalStatus: 'skipped',
                emailStatus: 'skipped',
                summary: res.reason,
                backendDetail: logDetailParts,
              })
              .catch(() => undefined);
          } else if (res.outcome === 'flagged') {
            flaggedCount += 1;
            reportItems.push({
              jobId: currentJob.id,
              company: currentJob.company,
              title: currentJob.title,
              portal: portalHost,
              outcome: 'flagged',
              qualificationCheck: res.qualificationNote,
              actionsTaken: res.reason,
            });
            setJobOutcomes((prev) => ({
              ...prev,
              [currentJob.id]: { status: 'flagged', reason: res.reason, timestamp: Date.now() },
            }));
            appendActivityLog({
              id: `${currentJob.id}-${Date.now()}`,
              timestamp: nowIso,
              jobId: currentJob.id,
              company: currentJob.company,
              title: currentJob.title,
              portalConfirmed: false,
              portalProof: '',
              emailSent: false,
              toEmail: res.toEmail,
              emailError: res.emailError,
              status: 'flagged',
              message: res.reason,
            });
            void pipelineApi
              .appendBackendLog({
                runId,
                category: 'browser_error',
                level: 'warning',
                company: currentJob.company,
                title: currentJob.title,
                portal: res.portalName || portalHost,
                url: currentJob.sourceUrl,
                portalStatus: 'failed',
                emailStatus: res.emailError ? 'failed' : res.toEmail ? 'skipped' : 'not_found',
                emailTo: res.toEmail,
                summary: `Flagged for manual check: ${res.reason}`,
                backendDetail: logDetailParts,
              })
              .catch(() => undefined);
          } else if (res.outcome === 'failed') {
            failedCount += 1;
            lastFailureDetail = `${currentJob.company}: ${res.reason}`;
            reportItems.push({
              jobId: currentJob.id,
              company: currentJob.company,
              title: currentJob.title,
              portal: portalHost,
              outcome: 'failed',
              qualificationCheck: res.qualificationNote,
              actionsTaken: res.reason,
            });
            setJobOutcomes((prev) => ({
              ...prev,
              [currentJob.id]: { status: 'failed', reason: res.reason, timestamp: Date.now() },
            }));
            appendActivityLog({
              id: `${currentJob.id}-${Date.now()}`,
              timestamp: nowIso,
              jobId: currentJob.id,
              company: currentJob.company,
              title: currentJob.title,
              portalConfirmed: false,
              portalProof: '',
              emailSent: false,
              toEmail: res.toEmail,
              emailError: res.emailError,
              status: 'failed',
              message: res.reason,
            });
            void pipelineApi
              .appendBackendLog({
                runId,
                category: 'browser_error',
                level: 'error',
                company: currentJob.company,
                title: currentJob.title,
                portal: res.portalName || portalHost,
                url: currentJob.sourceUrl,
                portalStatus: 'failed',
                emailStatus: res.emailError ? 'failed' : res.toEmail ? 'skipped' : 'not_found',
                emailTo: res.toEmail,
                summary: res.reason,
                backendDetail: logDetailParts,
              })
              .catch(() => undefined);
          } else if (res.outcome === 'stopped') {
            break;
          }

          completedSoFar += 1;
          setProgress((prev) => ({
            completed: completedSoFar,
            total: Math.max(prev.total, completedSoFar + pendingRunQueueRef.current.length),
          }));
        }
      } finally {
        runningRef.current = false;
        pausedRef.current = false;
        pendingRunQueueRef.current = [];
        activeJobIdRef.current = null;
        setQueuedRunIds([]);
        setIsRunning(false);
        setIsPaused(false);
        setActiveJob(null);
        setPhase('idle');
        setStatusMessage('');
        setOtpModalOpen(false);
        setLiveViewOpen(false);
        setActiveSession(null);
        activeSessionIdRef.current = null;

        const parts: string[] = [];
        if (portalConfirmedCount > 0) parts.push(`${portalConfirmedCount} verified on portal`);
        if (emailOnlyCount > 0) parts.push(`${emailOnlyCount} sent by HR email`);
        if (flaggedCount > 0) parts.push(`${flaggedCount} flagged for manual check`);
        if (qualificationSkippedCount > 0) parts.push(`${qualificationSkippedCount} skipped (qualification)`);
        if (suspicionSkippedCount > 0) parts.push(`${suspicionSkippedCount} skipped (suspicion notice)`);
        if (autoRemovedCount > 0) parts.push(`${autoRemovedCount} dead-end auto-removed`);
        if (skippedCount > 0) parts.push(`${skippedCount} skipped`);
        if (failedCount > 0) parts.push(`${failedCount} failed`);

        const headline =
          parts.length > 0 ? `Last run: ${parts.join(' · ')}.` : 'Last run completed.';

        if (reportItems.length > 0) {
          await pipelineApi
            .saveMasterRunReport({
              startedAt: runStartedIso,
              finishedAt: new Date().toISOString(),
              durationSec: Math.max(1, Math.round((Date.now() - runStartedMs) / 1000)),
              totalProcessed: reportItems.length,
              portalConfirmedCount,
              emailSentCount: reportItems.filter((i) => i.outcome === 'portal_and_email' || i.outcome === 'email_only').length,
              qualificationSkippedCount,
              suspicionSkippedCount,
              autoRemovedCount,
              flaggedCount,
              skippedCount,
              failedCount,
              summaryHeadline: headline,
              items: reportItems,
            })
            .catch(() => undefined);
          latestRef.current.onMasterMemoryUpdated?.();
        }

        if (forceStopRef.current) {
          setBanner({ tone: 'info', text: 'Auto-apply force stopped immediately.' });
        } else if (stopRef.current) {
          setBanner({
            tone: 'info',
            text:
              portalConfirmedCount + emailOnlyCount > 0
                ? `Stopped after ${portalConfirmedCount} portal-confirmed and ${emailOnlyCount} email-only application(s).`
                : 'Auto-apply stopped.',
          });
        } else if (
          portalConfirmedCount > 0 ||
          emailOnlyCount > 0 ||
          flaggedCount > 0 ||
          autoRemovedCount > 0 ||
          qualificationSkippedCount > 0 ||
          suspicionSkippedCount > 0
        ) {
          setBanner({
            tone: portalConfirmedCount > 0 || emailOnlyCount > 0 ? 'success' : 'info',
            text: headline,
          });
        } else if (failedCount > 0) {
          setBanner({
            tone: 'error',
            text: lastFailureDetail || 'Could not confirm portal submission automatically. Check the Verified Application Log below.',
          });
        }
      }
    },
    [appendActivityLog, runSingleJob, waitWhilePaused]
  );

  const cancelQueuedRunJob = useCallback((jobId: string) => {
    const before = pendingRunQueueRef.current.length;
    pendingRunQueueRef.current = pendingRunQueueRef.current.filter((j) => j.id !== jobId);
    const removed = before - pendingRunQueueRef.current.length;
    if (removed > 0) {
      setQueuedRunIds(pendingRunQueueRef.current.map((j) => j.id));
      setProgress((prev) => ({ ...prev, total: Math.max(prev.completed + 1, prev.total - removed) }));
    }
  }, []);

  const togglePause = useCallback(() => {
    if (!runningRef.current) return;
    pausedRef.current = !pausedRef.current;
    setIsPaused(pausedRef.current);
  }, []);

  const stopGracefully = useCallback(async () => {
    stopRef.current = true;
    pausedRef.current = false;
    pendingRunQueueRef.current = [];
    setQueuedRunIds([]);
    setIsPaused(false);
    setOtpModalOpen(false);
    const sid = activeSessionIdRef.current;
    if (sid) {
      await pipelineApi.stopAgentSession(sid).catch(() => undefined);
    }
  }, []);

  const forceStopNow = useCallback(async () => {
    stopRef.current = true;
    forceStopRef.current = true;
    pausedRef.current = false;
    pendingRunQueueRef.current = [];
    setQueuedRunIds([]);
    setIsPaused(false);
    setOtpModalOpen(false);
    setLiveViewOpen(false);
    const sid = activeSessionIdRef.current || undefined;
    activeSessionIdRef.current = null;
    setActiveSession(null);
    await pipelineApi.forceStopAgent(sid).catch(() => undefined);
  }, []);

  const interactModal = useCallback(
    async (
      action:
        | { type: 'click'; x: number; y: number }
        | { type: 'type'; text: string; pressEnter?: boolean; sensitive?: boolean }
        | { type: 'key'; key: string }
        | { type: 'scroll'; direction: 'up' | 'down' }
        | { type: 'back' }
    ) => {
      const sid = activeSessionIdRef.current;
      if (!sid) return;
      setModalBusy(true);
      setInteractionError(null);
      try {
        const { data } = await pipelineApi.interactAgentSession(sid, action);
        setActiveSession(data);
      } catch (err) {
        setInteractionError(
          err instanceof Error
            ? err.message
            : 'Could not interact with the live browser screen right now. Try clicking Continue or Open Tab.'
        );
      } finally {
        setModalBusy(false);
      }
    },
    []
  );

  const saveSessionCookiesNow = useCallback(async () => {
    setSavingCookies(true);
    setCookieSavedMessage(null);
    try {
      const { data: portals } = await pipelineApi.saveAndVerifyAgentPortals(
        undefined,
        latestRef.current.accountEmail
      );
      const connectedNames = portals.filter((p) => p.connected).map((p) => p.name);
      setCookieSavedMessage(
        connectedNames.length > 0
          ? `Saved login cookies (${connectedNames.join(', ')}) — stays signed in until expiry.`
          : 'Saved browser session cookies.'
      );
      setTimeout(() => setCookieSavedMessage(null), 5000);
    } catch {
      setCookieSavedMessage('Could not save session cookies right now.');
    } finally {
      setSavingCookies(false);
    }
  }, []);

  const resumeAfterOtp = useCallback(
    async (
      extraInstruction?: string,
      answers?: Array<{ elementIndex: number; value: string; label?: string }>
    ) => {
      const sid = activeSessionIdRef.current;
      if (!sid) return;
      setModalBusy(true);
      setInteractionError(null);
      try {
        await pipelineApi.saveAndVerifyAgentPortals(undefined, latestRef.current.accountEmail).catch(() => undefined);
        const current = activeSession;
        if (current?.status === 'awaiting_permission') {
          const { data } = await pipelineApi.approveAgentSession(sid);
          setActiveSession(data);
        } else {
          const { data } = await pipelineApi.resumeAgentSession(sid, extraInstruction, answers);
          setActiveSession(data);
        }
        setOtpModalOpen(false);
        setPhase('portal_apply');
      } catch (err) {
        setInteractionError(
          err instanceof Error
            ? err.message
            : 'Could not resume browser agent right now. Please try again.'
        );
      } finally {
        setModalBusy(false);
      }
    },
    [activeSession]
  );

  const markPortalAppliedManually = useCallback(() => {
    manualDecisionRef.current = 'mark_portal_done';
    setInteractionError(null);
    setOtpModalOpen(false);
  }, []);

  const skipCurrentJob = useCallback(() => {
    manualDecisionRef.current = 'skip_job';
    setInteractionError(null);
    setOtpModalOpen(false);
  }, []);

  const dismissBanner = useCallback(() => setBanner(null), []);
  const dismissInteractionError = useCallback(() => setInteractionError(null), []);

  return {
    isRunning,
    isPaused,
    activeJob,
    phase,
    statusMessage,
    progress,
    queuedRunIds,
    activeSession,
    liveViewOpen,
    setLiveViewOpen,
    otpModalOpen,
    modalBusy,
    savingCookies,
    cookieSavedMessage,
    banner,
    interactionError,
    llmUsage,
    jobOutcomes,
    activityLog,
    startAutoApply,
    cancelQueuedRunJob,
    clearActivityLog,
    clearAllQueueHistory,
    togglePause,
    stopGracefully,
    forceStopNow,
    interactModal,
    saveSessionCookiesNow,
    resumeAfterOtp,
    markPortalAppliedManually,
    skipCurrentJob,
    dismissBanner,
    dismissInteractionError,
  };
}
