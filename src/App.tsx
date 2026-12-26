import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signInWithRedirect, signOut, type User } from 'firebase/auth';
import {
  ArrowLeft,
  Home,
  ListChecks,
  Loader2,
  LogOut,
  MailCheck,
  Menu,
  MessageSquare,
  Moon,
  RefreshCw,
  ScrollText,
  Search,
  Settings,
  Smartphone,
  Sun,
  UserCheck,
  X,
} from 'lucide-react';
import { auth, googleProvider } from './lib/firebase';
import {
  clearAllUserJobs,
  clearUnappliedUserJobs,
  createJobRecord,
  deleteCandidateProfile,
  deleteJobRecord,
  ensureUserWorkspace,
  loadCandidateProfile,
  loadWorkspaceSettings,
  saveCandidateProfile,
  saveJobEvaluation,
  saveJobInterviewPrep,
  saveJobReviewAudit,
  saveJobTailoredPackage,
  saveWorkspaceSettings,
  subscribeUserJobs,
  updateJobOutcome,
  type NewJobInput,
} from './lib/store';
import {
  pipelineApi,
  setActiveAccountEmail,
  type LlmUsageSnapshot,
  type PortalSessionStatus,
} from './lib/pipelineApi';
import {
  createDefaultSettings,
  createEmptyProfile,
  type ApplicationStage,
  type CandidateProfile,
  type DiscoveredJobLead,
  type FitEvaluation,
  type FlaggedJobItem,
  type FollowUpRecord,
  type InterviewPrep,
  type JobApplication,
  type ReviewAudit,
  type SavedDiscoveryState,
  type TailoredPackage,
  type WorkspaceSettings,
} from './types/cadence';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OverviewView } from './components/OverviewView';
import { ProfileView } from './components/ProfileView';
import { DiscoverView } from './components/DiscoverView';
import { ApplyQueueView } from './components/ApplyQueueView';
import { FollowUpsView } from './components/FollowUpsView';
import { InterviewHubView } from './components/InterviewHubView';
import { SettingsView } from './components/SettingsView';
import { LogsView } from './components/LogsView';
import { AndroidAppPreview } from './components/AndroidAppPreview';
import { ApplicationStudioView, type StudioTab } from './components/ApplicationStudioView';
import { BackgroundApplyBar } from './components/BackgroundApplyBar';
import { OtpVerificationModal } from './components/OtpVerificationModal';
import { useAutoApplyEngine } from './hooks/useAutoApplyEngine';

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

type PrimaryTab = 'overview' | 'discover' | 'queue' | 'followups' | 'interviews' | 'logs' | 'android_preview' | 'settings';
type ActiveView = PrimaryTab | 'profile' | 'studio';

const BRAND_NAME = 'A&I Career Consultancy';
const THEME_STORAGE_KEY = 'ai_career_consultancy_theme';

function readInitialTheme(): 'light' | 'dark' {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'dark' || stored === 'light') return stored;
  } catch {
    // ignore storage restriction
  }
  return 'light';
}

function ConsultancyWorkspace() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [profile, setProfile] = useState<CandidateProfile | null>(null);
  const [profileExists, setProfileExists] = useState(false);
  const [settings, setSettings] = useState<WorkspaceSettings>(() => {
    const base = createDefaultSettings('guest');
    base.theme = readInitialTheme();
    return base;
  });
  const settingsRef = useRef<WorkspaceSettings>(settings);
  settingsRef.current = settings;
  const [settingsExists, setSettingsExists] = useState(false);

  const [jobs, setJobs] = useState<JobApplication[]>([]);
  const [portalSessions, setPortalSessions] = useState<PortalSessionStatus[]>([]);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<ActiveView>('overview');
  const [isMobileRoute, setIsMobileRoute] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return window.location.pathname === '/mobile' || params.get('mobile') === '1';
  });
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [studioInitialTab, setStudioInitialTab] = useState<StudioTab | null>(null);
  const [studioAutoFocusEmail, setStudioAutoFocusEmail] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [otpModalHiddenManually, setOtpModalHiddenManually] = useState(false);
  const [autopilotBusy, setAutopilotBusy] = useState(false);
  const [autopilotNotice, setAutopilotNotice] = useState<string | null>(null);
  const [masterMemoryRefreshTick, setMasterMemoryRefreshTick] = useState(0);
  const [smtpFromAddress, setSmtpFromAddress] = useState<string | null>(null);
  const [llmUsage, setLlmUsage] = useState<LlmUsageSnapshot | null>(null);
  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState(false);

  useEffect(() => {
    let active = true;
    let autoPinged = false;
    const refreshLlm = () => {
      pipelineApi
        .getLlmUsage()
        .then(({ data }) => {
          if (!active) return;
          setLlmUsage(data);
          if (!autoPinged && data.configured && data.status === 'idle') {
            autoPinged = true;
            pipelineApi
              .pingLlm()
              .then((pingRes) => {
                if (active && pingRes.data) setLlmUsage(pingRes.data);
              })
              .catch(() => undefined);
          }
        })
        .catch(() => undefined);
    };
    refreshLlm();
    const timer = window.setInterval(refreshLlm, 25000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const handleGmpQuota = () => setGmpQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleGmpQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', handleGmpQuota);
  }, []);

  // Apply Dark Mode class cleanly
  useEffect(() => {
    const isDark = settings.theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, settings.theme);
    } catch {
      // ignore storage restriction
    }
  }, [settings.theme]);

  // 1. Auth readiness gate + STRICT per-user X-Account-Email binding
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setActiveAccountEmail(nextUser?.email || '');
      setUser(nextUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  // 2. Load workspace, settings, jobs, and active user's connected portals once signed in
  useEffect(() => {
    if (!authReady || !user) {
      setProfile(null);
      setProfileExists(false);
      setSettingsExists(false);
      setJobs([]);
      setPortalSessions([]);
      setSmtpFromAddress(null);
      return;
    }

    let cancelled = false;
    let unsubscribeJobs: (() => void) | null = null;

    async function initWorkspace(currentUser: User) {
      setActiveAccountEmail(currentUser.email || '');
      setLoadingWorkspace(true);
      setWorkspaceError(null);
      try {
        await ensureUserWorkspace(currentUser);
        const [loadedProfile, loadedSettings, loadedPortals, modulesStatus] = await Promise.all([
          loadCandidateProfile(currentUser.uid),
          loadWorkspaceSettings(currentUser.uid),
          pipelineApi.getAgentPortals().catch(() => [] as PortalSessionStatus[]),
          pipelineApi.getModulesStatus().catch(() => null),
        ]);
        if (cancelled) return;

        setPortalSessions(loadedPortals);
        setSmtpFromAddress(modulesStatus?.smtp?.fromAddress || null);

        if (loadedProfile) {
          setProfile(loadedProfile);
          setProfileExists(true);
        } else {
          setProfile(
            createEmptyProfile(currentUser.uid, currentUser.email || '', currentUser.displayName || '')
          );
          setProfileExists(false);
        }

        if (loadedSettings) {
          const defaults = createDefaultSettings(currentUser.uid, currentUser.email || '');
          setSettings({
            ...defaults,
            ...loadedSettings,
            connectedPortals: {
              ...defaults.connectedPortals,
              ...(loadedSettings.connectedPortals || {}),
            },
            savedDiscovery: {
              ...defaults.savedDiscovery,
              ...(loadedSettings.savedDiscovery || {}),
            },
          });
          setSettingsExists(true);
        } else {
          const initial = createDefaultSettings(currentUser.uid, currentUser.email || '');
          initial.theme = readInitialTheme();
          setSettings(initial);
          setSettingsExists(false);
        }

        unsubscribeJobs = subscribeUserJobs(
          currentUser.uid,
          (nextJobs) => {
            if (!cancelled) setJobs(nextJobs);
          },
          (err) => {
            if (!cancelled) setWorkspaceError(err.message);
          }
        );
      } catch (err) {
        if (!cancelled) {
          setWorkspaceError(err instanceof Error ? err.message : 'Failed to initialize your workspace.');
        }
      } finally {
        if (!cancelled) setLoadingWorkspace(false);
      }
    }

    void initWorkspace(user);

    return () => {
      cancelled = true;
      if (unsubscribeJobs) unsubscribeJobs();
    };
  }, [authReady, user]);

  const selectedJob = useMemo(
    () => jobs.find((j) => j.id === selectedJobId) || null,
    [jobs, selectedJobId]
  );

  const profileReady = Boolean(
    profile &&
      (profile.experiences.length > 0 ||
        profile.skills.length > 0 ||
        profile.summary.trim().length > 20 ||
        profile.rawCvText.trim().length > 40)
  );

  const persistSettingsPatch = useCallback(
    async (updater: (prev: WorkspaceSettings) => WorkspaceSettings) => {
      const nextSettings = updater(settingsRef.current);
      settingsRef.current = nextSettings;
      setSettings(nextSettings);
      if (user) {
        try {
          await saveWorkspaceSettings(user.uid, nextSettings, settingsExists);
          setSettingsExists(true);
        } catch {
          // keep local copy if offline
        }
      }
    },
    [user, settingsExists]
  );

  const handleSaveTailoredPackage = useCallback(
    async (job: JobApplication, pkg: TailoredPackage, clearReview = false) => {
      if (!user) return;
      await saveJobTailoredPackage(user.uid, job.id, pkg, job.stage, clearReview);
    },
    [user]
  );

  const handleCompleteApplication = useCallback(
    async (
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
    ) => {
      if (!user) return;
      const appliedOn = todayIso();
      const nextDue = addDaysIso(3);
      const noteParts: string[] = [];
      if (result.portalApplied) {
        noteParts.push(`[${appliedOn}] Applied on job portal (${result.currentUrl || job.sourceUrl}).`);
      }
      if (result.emailSent && result.toEmail) {
        noteParts.push(
          `[${appliedOn}] Sent tailored CV & cover letter to ${result.toEmail}${result.emailFrom ? ` from ${result.emailFrom}` : ''}${result.emailMessageId ? ` (ID ${result.emailMessageId})` : ''}.`
        );
      } else if (result.emailError) {
        noteParts.push(`[${appliedOn}] HR email failed (${result.emailError}).`);
      }
      const mergedNotes = [job.notes?.trim(), ...noteParts].filter(Boolean).join('\n').slice(0, 5800);

      await updateJobOutcome(user.uid, job.id, {
        stage: 'applied',
        appliedDate: job.appliedDate || appliedOn,
        notes: mergedNotes,
        contactEmail: result.toEmail || job.contactEmail || '',
        contactPhone: result.discoveredPhone || job.contactPhone || '',
      });

      await persistSettingsPatch((prev) => {
        const currentMap = prev.savedDiscovery?.followUpRecords || {};
        const currentRec = currentMap[job.id] || { followUpCount: 0 };
        const resolvedPortalName = result.portalName || currentRec.portalName || '';
        const resolvedEmailFrom = result.emailFrom || currentRec.emailFrom || '';
        const resolvedMessageId = result.emailMessageId || currentRec.emailMessageId || '';
        const resolvedEmailError = result.emailSent
          ? ''
          : result.emailError || currentRec.emailError || '';

        return {
          ...prev,
          savedDiscovery: {
            ...prev.savedDiscovery,
            queuedJobIds: (prev.savedDiscovery?.queuedJobIds || []).filter((id) => id !== job.id),
            followUpRecords: {
              ...currentMap,
              [job.id]: {
                ...currentRec,
                followUpCount: currentRec.followUpCount || 0,
                portalApplied: result.portalApplied || Boolean(currentRec.portalApplied),
                portalAppliedAt: result.portalApplied
                  ? currentRec.portalAppliedAt || appliedOn
                  : currentRec.portalAppliedAt || '',
                ...(resolvedPortalName ? { portalName: resolvedPortalName } : {}),
                emailSent: result.emailSent || Boolean(currentRec.emailSent),
                emailSentAt: result.emailSent
                  ? currentRec.emailSentAt || appliedOn
                  : currentRec.emailSentAt || '',
                ...(resolvedEmailFrom ? { emailFrom: resolvedEmailFrom } : {}),
                ...(resolvedMessageId ? { emailMessageId: resolvedMessageId } : {}),
                emailError: resolvedEmailError,
                emailSkipped: !result.emailSent && !currentRec.emailSent,
                nextFollowUpDueAt: currentRec.nextFollowUpDueAt || nextDue,
                responded: false,
              },
            },
          },
        };
      });

      // Permanently log 'applied' in per-user backend discovery history so this company+role NEVER repeats!
      void pipelineApi
        .recordDiscoveryHistory(
          [{ company: job.company, title: job.title, sourceUrl: job.sourceUrl }],
          'applied'
        )
        .catch(() => undefined);
    },
    [user, persistSettingsPatch]
  );

  const followUpRecords = settings.savedDiscovery?.followUpRecords || {};
  const queuedJobIds = settings.savedDiscovery?.queuedJobIds || [];
  const flaggedJobs = settings.savedDiscovery?.flaggedJobs || [];

  const handleAutoRemoveDeadEndJob = useCallback(
    async (job: JobApplication) => {
      if (!user) return;
      await persistSettingsPatch((prev) => ({
        ...prev,
        savedDiscovery: {
          ...prev.savedDiscovery,
          queuedJobIds: (prev.savedDiscovery?.queuedJobIds || []).filter((id) => id !== job.id),
        },
      }));
      void pipelineApi
        .recordDiscoveryHistory(
          [{ company: job.company, title: job.title, sourceUrl: job.sourceUrl }],
          'dismissed'
        )
        .catch(() => undefined);
      setMasterMemoryRefreshTick((n) => n + 1);
    },
    [user, persistSettingsPatch]
  );

  const handleFlagManualJob = useCallback(
    async (job: JobApplication, reason: string, screenshotDataUrl?: string) => {
      if (!user) return;
      const portalHost = (() => {
        if (!job.sourceUrl) return 'Direct';
        try {
          return new URL(job.sourceUrl).hostname.replace(/^www\./, '');
        } catch {
          return 'Portal';
        }
      })();
      const compactShot =
        screenshotDataUrl && screenshotDataUrl.length < 65000 ? screenshotDataUrl : undefined;
      const entry: FlaggedJobItem = {
        id: `flag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        jobId: job.id,
        company: job.company,
        title: job.title,
        location: job.location || 'India',
        portal: portalHost,
        sourceUrl: job.sourceUrl || '',
        contactEmail: job.contactEmail || '',
        contactPhone: job.contactPhone || '',
        reason: reason.slice(0, 600),
        screenshotDataUrl: compactShot,
        flaggedAt: new Date().toISOString(),
      };
      await persistSettingsPatch((prev) => {
        const existing = (prev.savedDiscovery?.flaggedJobs || []).filter(
          (f) =>
            f.jobId !== job.id &&
            !(
              f.company.toLowerCase().trim() === job.company.toLowerCase().trim() &&
              f.title.toLowerCase().trim() === job.title.toLowerCase().trim()
            )
        );
        return {
          ...prev,
          savedDiscovery: {
            ...prev.savedDiscovery,
            queuedJobIds: (prev.savedDiscovery?.queuedJobIds || []).filter((id) => id !== job.id),
            flaggedJobs: [entry, ...existing].slice(0, 60),
          },
        };
      });
      setMasterMemoryRefreshTick((n) => n + 1);
    },
    [user, persistSettingsPatch]
  );

  const autoApply = useAutoApplyEngine({
    profile,
    profileReady,
    settings,
    accountEmail: user?.email || '',
    followUpRecords,
    onSaveTailoredPackage: handleSaveTailoredPackage,
    onCompleteApplication: handleCompleteApplication,
    onAutoRemoveDeadEndJob: handleAutoRemoveDeadEndJob,
    onFlagManualJob: handleFlagManualJob,
    onMasterMemoryUpdated: () => setMasterMemoryRefreshTick((n) => n + 1),
  });

  // Reset manual minimize flag whenever a brand-new OTP prompt triggers
  useEffect(() => {
    if (autoApply.otpModalOpen) {
      setOtpModalHiddenManually(false);
    }
  }, [autoApply.otpModalOpen, autoApply.activeJob?.id]);

  async function handleSignIn() {
    setAuthError(null);
    setSigningIn(true);
    try {
      googleProvider.setCustomParameters({ prompt: 'select_account' });
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      const msg = err instanceof Error ? err.message : 'Sign-in was interrupted.';
      if (code === 'auth/popup-blocked' || msg.includes('popup-blocked')) {
        await signInWithRedirect(auth, googleProvider);
        return;
      }
      if (code === 'auth/unauthorized-domain' || msg.includes('unauthorized-domain')) {
        setAuthError(
          `Domain "${window.location.hostname}" is not authorized in Firebase Auth. Add "${window.location.hostname}" in Firebase Console → Authentication → Settings → Authorized domains.`
        );
      } else if (!msg.includes('popup-closed-by-user')) {
        setAuthError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  }

  const syncedMapsKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!user || loadingWorkspace) return;
    let cancelled = false;
    async function backupMapsToFirestore() {
      try {
        let res = await fetch('/api/maps/offices', {
          headers: user?.email ? { 'X-Account-Email': user.email } : undefined,
        });
        let json = await res.json().catch(() => null);
        if (!cancelled && (!json?.ok || !Array.isArray(json.data) || json.data.length === 0)) {
          res = await fetch('/api/maps/offices');
          json = await res.json().catch(() => null);
        }
        if (cancelled || !json?.ok || !Array.isArray(json.data) || json.data.length === 0) return;

        const existingKeys = new Set(
          jobs
            .filter((j) => j.requirements?.includes('GMAPS_OFFICE'))
            .map((j) => `${j.company.toLowerCase().trim()}::${j.location.toLowerCase().trim()}`)
        );

        for (const row of json.data as Array<{
          id: string;
          zoneLabel?: string;
          company: string;
          address?: string;
          website?: string;
          phone?: string;
          hrEmail?: string;
          rating?: number;
          reviewCount?: number;
          verificationBadge?: string;
          mapsUrl?: string;
          callStatus?: string;
          isDone?: boolean;
        }>) {
          if (cancelled || !user) break;
          const key = `${(row.company || '').toLowerCase().trim()}::${(row.zoneLabel || 'Kolkata').toLowerCase().trim()}`;
          if (!row.company || existingKeys.has(key) || syncedMapsKeysRef.current.has(key)) continue;
          syncedMapsKeysRef.current.add(key);
          const newJobId = await createJobRecord(user.uid, {
            title: 'Google Maps Office Outreach',
            company: row.company,
            location: row.zoneLabel || 'Kolkata',
            workMode: 'Onsite',
            compensation: 'Not disclosed',
            sourceUrl: row.website || row.mapsUrl || 'https://maps.google.com',
            sourceType: 'search',
            description: JSON.stringify({
              address: row.address || '',
              website: row.website || '',
              mapsUrl: row.mapsUrl || '',
              rating: row.rating,
              reviewCount: row.reviewCount,
              verificationBadge: row.verificationBadge || '',
              mapsRowId: row.id,
            }),
            requirements: ['GMAPS_OFFICE', row.id],
            niceToHaves: [],
            contactEmail: row.hrEmail || '',
            contactPhone: row.phone || '',
          }).catch(() => null);
          if (newJobId && (row.callStatus || row.isDone)) {
            await updateJobOutcome(user.uid, newJobId, {
              notes: JSON.stringify({
                callStatus: row.callStatus || 'Ready to Call',
                isDone: Boolean(row.isDone),
              }),
            }).catch(() => undefined);
          }
        }
      } catch {
        // ignore transient local fetch error
      }
    }
    void backupMapsToFirestore();
    return () => {
      cancelled = true;
    };
  }, [user, loadingWorkspace, jobs.length, activeView]);

  const handleUpdateMapsFirestore = useCallback(
    async (firestoreJobId: string | undefined, callStatus: string, isDone: boolean) => {
      if (!user || !firestoreJobId) return;
      await updateJobOutcome(user.uid, firestoreJobId, {
        notes: JSON.stringify({ callStatus, isDone }),
      });
    },
    [user]
  );

  async function handleSwitchAccount() {
    setAuthError(null);
    setSigningIn(true);
    try {
      await autoApply.forceStopNow();
      const switchProvider = new GoogleAuthProvider();
      switchProvider.setCustomParameters({ prompt: 'select_account' });
      await signInWithPopup(auth, switchProvider);
      setSelectedJobId(null);
      setActiveView('overview');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Account switch was interrupted.';
      if (!msg.includes('popup-closed-by-user')) {
        setWorkspaceError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  }

  async function handleSignOut() {
    await autoApply.forceStopNow();
    setActiveAccountEmail('');
    await signOut(auth);
    setSelectedJobId(null);
    setActiveView('overview');
  }

  async function handleSaveProfile(updated: CandidateProfile) {
    if (!user) return;
    await saveCandidateProfile(user.uid, updated, profileExists);
    setProfile(updated);
    setProfileExists(true);

    const syncedRole =
      updated.hardGates.targetRoles.find((r) => r.trim()) ||
      updated.headline.trim() ||
      settingsRef.current.savedDiscovery?.roleQuery ||
      '';
    const syncedKeywords = updated.skills.slice(0, 6).join(', ');
    const syncedLocation =
      updated.hardGates.preferredLocations.find((l) => l.trim()) ||
      updated.location.trim() ||
      settingsRef.current.savedDiscovery?.location ||
      '';

    if (syncedRole || syncedKeywords || syncedLocation) {
      await persistSettingsPatch((prev) => ({
        ...prev,
        savedDiscovery: {
          ...prev.savedDiscovery,
          roleQuery: syncedRole || prev.savedDiscovery.roleQuery,
          keywords: syncedKeywords || prev.savedDiscovery.keywords,
          location: syncedLocation || prev.savedDiscovery.location,
        },
      }));
    }
  }

  async function handleSaveSettings(updated: WorkspaceSettings) {
    setSettings(updated);
    if (!user) return;
    await saveWorkspaceSettings(user.uid, updated, settingsExists);
    setSettingsExists(true);
  }

  async function handleToggleTheme() {
    const nextTheme: 'light' | 'dark' = settings.theme === 'dark' ? 'light' : 'dark';
    await handleSaveSettings({ ...settings, theme: nextTheme });
  }

  async function handleUpdateSavedDiscovery(nextDiscovery: SavedDiscoveryState) {
    await persistSettingsPatch((prev) => ({
      ...prev,
      savedDiscovery: {
        ...nextDiscovery,
        queuedJobIds: nextDiscovery.queuedJobIds ?? prev.savedDiscovery?.queuedJobIds ?? [],
        followUpRecords: nextDiscovery.followUpRecords ?? prev.savedDiscovery?.followUpRecords ?? {},
        dismissedKeys: nextDiscovery.dismissedKeys ?? prev.savedDiscovery?.dismissedKeys ?? [],
        discoveryPage: nextDiscovery.discoveryPage ?? prev.savedDiscovery?.discoveryPage ?? 1,
        flaggedJobs: nextDiscovery.flaggedJobs ?? prev.savedDiscovery?.flaggedJobs ?? [],
        mapsLeads: nextDiscovery.mapsLeads ?? prev.savedDiscovery?.mapsLeads ?? [],
      },
    }));
  }

  async function handleAddToQueue(jobIds: string[]) {
    if (!jobIds.length) return;
    await persistSettingsPatch((prev) => {
      const existing = prev.savedDiscovery?.queuedJobIds || [];
      const merged = Array.from(new Set([...existing, ...jobIds])).slice(0, 80);
      return {
        ...prev,
        savedDiscovery: {
          ...prev.savedDiscovery,
          queuedJobIds: merged,
        },
      };
    });
  }

  async function handleRemoveFromQueue(jobId: string) {
    const removedJob = jobs.find((j) => j.id === jobId);
    await persistSettingsPatch((prev) => ({
      ...prev,
      savedDiscovery: {
        ...prev.savedDiscovery,
        queuedJobIds: (prev.savedDiscovery?.queuedJobIds || []).filter((id) => id !== jobId),
      },
    }));
    if (removedJob) {
      void pipelineApi
        .recordMasterEvent({
          eventType: 'user_removed',
          company: removedJob.company,
          title: removedJob.title,
          url: removedJob.sourceUrl,
          detail: 'User manually removed job from Apply Queue.',
        })
        .then(() => setMasterMemoryRefreshTick((n) => n + 1))
        .catch(() => undefined);
    }
  }

  async function handleClearQueue() {
    await persistSettingsPatch((prev) => ({
      ...prev,
      savedDiscovery: {
        ...prev.savedDiscovery,
        queuedJobIds: [],
      },
    }));
  }

  async function handleClearAllQueue() {
    if (!user || autoApply.isRunning) return;
    await clearUnappliedUserJobs(user.uid);
    await persistSettingsPatch((prev) => ({
      ...prev,
      savedDiscovery: {
        ...prev.savedDiscovery,
        queuedJobIds: [],
        flaggedJobs: [],
      },
    }));
    autoApply.clearAllQueueHistory();
  }

  async function handleFlagDiscoveredLead(lead: DiscoveredJobLead, reason: string) {
    if (!user) return;
    const keyCompany = lead.company.toLowerCase().trim();
    const keyTitle = lead.title.toLowerCase().trim();
    const existingJob = jobs.find(
      (j) => j.company.toLowerCase().trim() === keyCompany && j.title.toLowerCase().trim() === keyTitle
    );
    const jobId =
      existingJob?.id ||
      (await createJobRecord(user.uid, {
        title: lead.title,
        company: lead.company,
        location: lead.location || 'India',
        workMode: lead.workMode || 'Unspecified',
        compensation: lead.compensation || 'Not disclosed',
        sourceUrl: lead.sourceUrl || '',
        sourceType: 'search',
        description: lead.summary || `${lead.title} at ${lead.company}`,
        requirements: Array.isArray(lead.requirements) ? lead.requirements : [],
        niceToHaves: [],
        contactEmail: lead.contactEmail || '',
        contactPhone: lead.contactPhone || '',
        contactName: lead.contactName || '',
      }));
    const synthetic: JobApplication = existingJob || {
      id: jobId,
      ownerId: user.uid,
      title: lead.title,
      company: lead.company,
      location: lead.location || 'India',
      workMode: lead.workMode || 'Unspecified',
      compensation: lead.compensation || 'Not disclosed',
      sourceUrl: lead.sourceUrl || '',
      sourceType: 'search',
      description: lead.summary || '',
      requirements: Array.isArray(lead.requirements) ? lead.requirements : [],
      niceToHaves: [],
      stage: 'saved',
      fitScore: -1,
      appliedDate: '',
      notes: '',
      contactEmail: lead.contactEmail || '',
      contactPhone: lead.contactPhone || '',
      contactName: lead.contactName || '',
    };
    await handleFlagManualJob(synthetic, reason);
  }

  async function handleDismissFlaggedJob(flaggedId: string) {
    await persistSettingsPatch((prev) => ({
      ...prev,
      savedDiscovery: {
        ...prev.savedDiscovery,
        flaggedJobs: (prev.savedDiscovery?.flaggedJobs || []).filter((f) => f.id !== flaggedId),
      },
    }));
  }

  async function handleClearFlaggedJobs() {
    await persistSettingsPatch((prev) => ({
      ...prev,
      savedDiscovery: {
        ...prev.savedDiscovery,
        flaggedJobs: [],
      },
    }));
  }

  async function handleMarkFlaggedApplied(item: FlaggedJobItem) {
    if (!user) return;
    let targetJob = item.jobId ? jobs.find((j) => j.id === item.jobId) : undefined;
    if (!targetJob) {
      const newId = await createJobRecord(user.uid, {
        title: item.title,
        company: item.company,
        location: item.location || 'India',
        workMode: 'Unspecified',
        compensation: 'Not disclosed',
        sourceUrl: item.sourceUrl || '',
        sourceType: 'search',
        description: `${item.title} at ${item.company}`,
        requirements: [],
        niceToHaves: [],
        contactEmail: item.contactEmail || '',
        contactPhone: item.contactPhone || '',
        contactName: '',
      });
      targetJob = {
        id: newId,
        ownerId: user.uid,
        title: item.title,
        company: item.company,
        location: item.location || 'India',
        workMode: 'Unspecified',
        compensation: 'Not disclosed',
        sourceUrl: item.sourceUrl || '',
        sourceType: 'search',
        description: `${item.title} at ${item.company}`,
        requirements: [],
        niceToHaves: [],
        stage: 'saved',
        fitScore: -1,
        appliedDate: '',
        notes: '',
        contactEmail: item.contactEmail || '',
        contactPhone: item.contactPhone || '',
      };
    }
    await handleCompleteApplication(targetJob, {
      portalApplied: true,
      portalName: item.portal || 'Manual Check',
      emailSent: false,
      discoveredPhone: item.contactPhone,
      currentUrl: item.sourceUrl,
    });
    await handleDismissFlaggedJob(item.id);
  }

  async function handleRetryFlaggedJob(item: FlaggedJobItem) {
    if (!user) return;
    await handleDismissFlaggedJob(item.id);
    let targetJob = item.jobId ? jobs.find((j) => j.id === item.jobId) : undefined;
    if (!targetJob) {
      const newId = await createJobRecord(user.uid, {
        title: item.title,
        company: item.company,
        location: item.location || 'India',
        workMode: 'Unspecified',
        compensation: 'Not disclosed',
        sourceUrl: item.sourceUrl || '',
        sourceType: 'search',
        description: `${item.title} at ${item.company}`,
        requirements: [],
        niceToHaves: [],
        contactEmail: item.contactEmail || '',
        contactPhone: item.contactPhone || '',
        contactName: '',
      });
      targetJob = {
        id: newId,
        ownerId: user.uid,
        title: item.title,
        company: item.company,
        location: item.location || 'India',
        workMode: 'Unspecified',
        compensation: 'Not disclosed',
        sourceUrl: item.sourceUrl || '',
        sourceType: 'search',
        description: `${item.title} at ${item.company}`,
        requirements: [],
        niceToHaves: [],
        stage: 'saved',
        fitScore: -1,
        appliedDate: '',
        notes: '',
        contactEmail: item.contactEmail || '',
        contactPhone: item.contactPhone || '',
      };
    }
    await handleAddToQueue([targetJob.id]);
    void autoApply.startAutoApply([targetJob]);
  }

  async function handleUpdateFollowUpRecord(jobId: string, patch: Partial<FollowUpRecord>) {
    await persistSettingsPatch((prev) => {
      const currentMap = prev.savedDiscovery?.followUpRecords || {};
      const currentRec = currentMap[jobId] || { followUpCount: 0 };
      return {
        ...prev,
        savedDiscovery: {
          ...prev.savedDiscovery,
          followUpRecords: {
            ...currentMap,
            [jobId]: {
              ...currentRec,
              ...patch,
            },
          },
        },
      };
    });
  }

  async function handleCreateJob(input: NewJobInput, openImmediately = false): Promise<string> {
    if (!user) throw new Error('Sign in required.');
    const newId = await createJobRecord(user.uid, input);
    if (openImmediately) {
      setSelectedJobId(newId);
      setActiveView('studio');
    }
    return newId;
  }

  async function handleAutoApplyLead(input: NewJobInput) {
    if (!user) return;
    const newId = await createJobRecord(user.uid, input);
    await handleAddToQueue([newId]);
    const syntheticJob: JobApplication = {
      id: newId,
      ownerId: user.uid,
      title: input.title,
      company: input.company,
      location: input.location,
      workMode: input.workMode,
      compensation: input.compensation,
      sourceUrl: input.sourceUrl,
      sourceType: input.sourceType,
      description: input.description,
      requirements: input.requirements,
      niceToHaves: input.niceToHaves,
      stage: 'saved',
      fitScore: -1,
      evaluation: null,
      tailoredPackage: null,
      reviewAudit: null,
      interviewPrep: null,
      appliedDate: '',
      notes: '',
      contactEmail: input.contactEmail || '',
      contactPhone: input.contactPhone || '',
      contactName: input.contactName || '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    void autoApply.startAutoApply([syntheticJob]);
  }

  async function handleImportJobs(inputs: NewJobInput[]): Promise<number> {
    if (!user) throw new Error('Sign in required.');
    let created = 0;
    for (const input of inputs) {
      await createJobRecord(user.uid, input);
      created += 1;
    }
    return created;
  }

  async function handleSaveEvaluation(job: JobApplication, evaluation: FitEvaluation) {
    if (!user) return;
    await saveJobEvaluation(user.uid, job.id, evaluation, job.stage);
  }

  async function handleSaveReviewAudit(
    job: JobApplication,
    audit: ReviewAudit,
    updatedPkg?: TailoredPackage
  ) {
    if (!user) return;
    await saveJobReviewAudit(user.uid, job.id, audit, updatedPkg);
  }

  async function handleSaveInterviewPrep(job: JobApplication, prep: InterviewPrep) {
    if (!user) return;
    await saveJobInterviewPrep(user.uid, job.id, prep);
  }

  async function handleUpdateOutcome(
    job: JobApplication,
    fields: {
      stage?: ApplicationStage;
      appliedDate?: string;
      notes?: string;
      contactEmail?: string;
      contactPhone?: string;
      contactName?: string;
    }
  ) {
    if (!user) return;
    await updateJobOutcome(user.uid, job.id, fields);
  }

  async function handleDeleteJob(job: JobApplication) {
    if (!user) return;
    await deleteJobRecord(user.uid, job.id);
    await handleRemoveFromQueue(job.id);
    if (selectedJobId === job.id) {
      setSelectedJobId(null);
      setActiveView('queue');
    }
  }

  async function handleRunMasterAutopilot() {
    if (!user || !profile || autopilotBusy || autoApply.isRunning) return;
    setAutopilotBusy(true);
    setAutopilotNotice('Master Autopilot is checking your queue, connected portals, and learned rules...');

    try {
      // 1. If there are already unapplied jobs in Apply Queue, launch Auto-Apply on them immediately
      const unappliedMap = new Map(
        jobs
          .filter(
            (j) =>
              !['applied', 'screening', 'interview', 'offer', 'signed', 'rejected', 'withdrawn'].includes(
                j.stage
              )
          )
          .map((j) => [j.id, j])
      );
      const pendingQueued = queuedJobIds
        .map((id) => unappliedMap.get(id))
        .filter((j): j is JobApplication => Boolean(j));

      if (pendingQueued.length > 0) {
        setAutopilotNotice(
          `Master Autopilot launched on ${pendingQueued.length} queued job${pendingQueued.length > 1 ? 's' : ''}.`
        );
        setActiveView('queue');
        void autoApply.startAutoApply(pendingQueued);
        return;
      }

      // 2. Otherwise discover fresh CV-matched jobs from connected portals, skip dead-end rules, queue & apply!
      const freshPortals = await pipelineApi.getAgentPortals().catch(() => portalSessions);
      setPortalSessions(freshPortals);
      const allowedPortals = (['linkedin', 'naukri', 'apna', 'shine', 'internshala'] as const).filter((key) =>
        freshPortals.some((p) => p.key === key && p.connected)
      );

      const roleQuery =
        settings.savedDiscovery?.roleQuery?.trim() ||
        profile.hardGates.targetRoles.find((r) => r.trim()) ||
        profile.headline?.trim() ||
        profile.experiences[0]?.role?.trim() ||
        '';
      if (!roleQuery) {
        setAutopilotNotice('Upload your CV or set a Target Role in Profile & CV first so Master Autopilot knows what roles to apply for.');
        setActiveView('profile');
        return;
      }

      const location =
        settings.savedDiscovery?.location?.trim() ||
        profile.hardGates.preferredLocations.find((l) => l.trim()) ||
        profile.location?.trim() ||
        'Kolkata, West Bengal, India';
      const keywords =
        settings.savedDiscovery?.keywords?.trim() || profile.skills.filter(Boolean).slice(0, 8).join(', ');

      const excludeKeys = jobs.flatMap((j) => [
        `${j.company.toLowerCase()}::${j.title.toLowerCase()}`,
        ...(j.sourceUrl ? [j.sourceUrl.trim().toLowerCase()] : []),
      ]);

      setAutopilotNotice(`Master Autopilot scanning connected portals for "${roleQuery}"...`);
      const [{ data: discovered }, masterMemRes] = await Promise.all([
        pipelineApi.discoverJobs({
          roleQuery,
          location,
          workMode: settings.savedDiscovery?.workMode || 'Any',
          keywords,
          profile,
          sourceMode: 'all',
          includeRemoteInternational: true,
          page: (settings.savedDiscovery?.discoveryPage || 0) + 1,
          freshOnly: true,
          excludeKeys,
          allowedPortals: [...allowedPortals],
          strictConnectedOnly: true,
        }),
        pipelineApi.getMasterAgentMemory().catch(() => null),
      ]);

      const autoRemoveTargets = new Set(
        (masterMemRes?.data?.learnedRules || [])
          .filter((r) => r.action === 'auto_remove_dead_end')
          .map((r) => r.target.toLowerCase())
      );
      const preferredTargets = new Set(
        (masterMemRes?.data?.learnedRules || [])
          .filter((r) => r.action === 'prefer_portal')
          .map((r) => r.target.toLowerCase())
      );

      const eligibleLeads = (discovered.leads || []).filter((lead) => {
        const hay = `${lead.sourcePortal || ''} ${lead.sourceUrl || ''}`.toLowerCase();
        for (const blocked of autoRemoveTargets) {
          if (blocked && hay.includes(blocked) && !lead.contactEmail) return false;
        }
        return true;
      });

      eligibleLeads.sort((a, b) => {
        const hayA = `${a.sourcePortal || ''} ${a.sourceUrl || ''}`.toLowerCase();
        const hayB = `${b.sourcePortal || ''} ${b.sourceUrl || ''}`.toLowerCase();
        const prefA = Array.from(preferredTargets).some((t) => hayA.includes(t)) ? 1 : 0;
        const prefB = Array.from(preferredTargets).some((t) => hayB.includes(t)) ? 1 : 0;
        if (prefA !== prefB) return prefB - prefA;
        return (b.matchRating ?? 0) - (a.matchRating ?? 0);
      });

      const enforceQual = masterMemRes?.data?.settings?.enforceQualificationCheck !== false;
      let qualFilteredLeads = eligibleLeads;
      let preSkippedQualCount = 0;

      if (enforceQual && eligibleLeads.length > 0) {
        const checks = await Promise.all(
          eligibleLeads.slice(0, 14).map(async (lead) => {
            try {
              const { data } = await pipelineApi.checkJobQualification({
                profile,
                jobTitle: lead.title,
                jobDescription: lead.summary || '',
                requirements: Array.isArray(lead.requirements) ? lead.requirements : [],
              });
              return { lead, check: data };
            } catch {
              return { lead, check: null };
            }
          })
        );
        qualFilteredLeads = checks
          .filter((item) => !item.check || item.check.qualified)
          .map((item) => item.lead);
        preSkippedQualCount = checks.length - qualFilteredLeads.length;
      }

      const topBatch = qualFilteredLeads.slice(0, 6);
      if (topBatch.length === 0) {
        setAutopilotNotice(
          preSkippedQualCount > 0
            ? `Master Autopilot skipped ${preSkippedQualCount} role${preSkippedQualCount > 1 ? 's' : ''} requiring more experience than your CV. Adjust your Target Role or toggle Qualification Check on Home.`
            : 'No brand-new eligible openings were found on this pass. Try adjusting your Target Role in Find Jobs.'
        );
        return;
      }

      const createdJobs: JobApplication[] = [];
      const createdIds: string[] = [];
      for (const lead of topBatch) {
        const input: NewJobInput = {
          title: lead.title,
          company: lead.company,
          location: lead.location || location,
          workMode: lead.workMode || 'Unspecified',
          compensation: lead.compensation || 'Not disclosed',
          sourceUrl: lead.sourceUrl || '',
          sourceType: 'search',
          description: lead.summary || `${lead.title} at ${lead.company}`,
          requirements: Array.isArray(lead.requirements) ? lead.requirements : [],
          niceToHaves: [],
          contactEmail: lead.contactEmail || '',
          contactPhone: lead.contactPhone || '',
          contactName: lead.contactName || '',
        };
        const newId = await createJobRecord(user.uid, input);
        createdIds.push(newId);
        createdJobs.push({
          id: newId,
          ownerId: user.uid,
          ...input,
          stage: 'saved',
          fitScore: -1,
          evaluation: null,
          tailoredPackage: null,
          reviewAudit: null,
          interviewPrep: null,
          appliedDate: '',
          notes: '',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }

      await handleAddToQueue(createdIds);
      setAutopilotNotice(
        `Master Autopilot queued ${createdJobs.length} top fresh match${createdJobs.length > 1 ? 'es' : ''} and started autonomous applications.`
      );
      setActiveView('queue');
      void autoApply.startAutoApply(createdJobs);
    } catch (err) {
      setAutopilotNotice(err instanceof Error ? err.message : 'Master Autopilot could not start right now.');
    } finally {
      setAutopilotBusy(false);
      setMasterMemoryRefreshTick((n) => n + 1);
    }
  }

  async function handleMarkEmailSentFromStudio(job: JobApplication, toEmail: string) {
    const existingRec = followUpRecords[job.id];
    await handleCompleteApplication(job, {
      portalApplied: Boolean(existingRec?.portalApplied),
      emailSent: true,
      toEmail,
    });
  }

  async function handleSkipEmailFromStudio(job: JobApplication) {
    const existingRec = followUpRecords[job.id];
    await handleCompleteApplication(job, {
      portalApplied: Boolean(existingRec?.portalApplied) || true,
      emailSent: Boolean(existingRec?.emailSent),
    });
    setActiveView('followups');
  }

  async function handleClearWorkspaceData(
    scope: 'jobs_and_queue' | 'factory_reset'
  ): Promise<{ deletedJobs: number }> {
    if (!user) return { deletedJobs: 0 };
    await autoApply.forceStopNow();

    const deletedJobs = await clearAllUserJobs(user.uid);
    setSelectedJobId(null);

    if (scope === 'factory_reset') {
      await deleteCandidateProfile(user.uid).catch(() => undefined);
      const freshProfile = createEmptyProfile(user.uid, user.email || '', user.displayName || '');
      setProfile(freshProfile);
      setProfileExists(false);

      const freshSettings = createDefaultSettings(user.uid, user.email || '');
      freshSettings.theme = settingsRef.current.theme;
      settingsRef.current = freshSettings;
      setSettings(freshSettings);
      await saveWorkspaceSettings(user.uid, freshSettings, settingsExists);
      setSettingsExists(true);

      await Promise.all([
        pipelineApi.clearAgentPortalCookies().catch(() => undefined),
        pipelineApi.clearAllAgentCredentials().catch(() => undefined),
      ]);
    } else {
      const defaults = createDefaultSettings(user.uid, user.email || '');
      const cleanedSettings: WorkspaceSettings = {
        ...settingsRef.current,
        savedDiscovery: defaults.savedDiscovery,
      };
      settingsRef.current = cleanedSettings;
      setSettings(cleanedSettings);
      await saveWorkspaceSettings(user.uid, cleanedSettings, settingsExists);
      setSettingsExists(true);
    }

    return { deletedJobs };
  }

  function openJobStudio(jobId: string) {
    setStudioInitialTab(null);
    setStudioAutoFocusEmail(false);
    setSelectedJobId(jobId);
    setActiveView('studio');
    setMobileNavOpen(false);
  }

  // Loading auth state
  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm text-[#52525B]">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading {BRAND_NAME}...</span>
        </div>
      </div>
    );
  }

  // Clean Layman Sign-In Screen
  if (!user) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex flex-col">
        <header className="border-b border-[#E4E4E7] bg-white">
          <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between gap-6">
            <span className="text-base font-bold tracking-tight text-[#18181B] font-display whitespace-nowrap">
              {BRAND_NAME}
            </span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                aria-label="Toggle theme"
                onClick={() => void handleToggleTheme()}
                className="p-2 text-[#52525B] hover:text-[#18181B] border border-[#E4E4E7] rounded-md"
              >
                {settings.theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={handleSignIn}
                disabled={signingIn}
                className="px-4 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50"
              >
                {signingIn ? 'Signing in...' : 'Sign in with Google'}
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center px-6 py-16">
          <div className="max-w-4xl w-full grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
            <div className="lg:col-span-7 space-y-5">
              <p className="text-xs font-medium text-[#52525B]">
                Automated Job Search &amp; Applications
              </p>
              <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight text-[#18181B] leading-[1.15]">
                Link your job portals once. Apply to fresh roles automatically.
              </h1>
              <p className="text-sm sm:text-base text-[#52525B] leading-relaxed">
                {BRAND_NAME} connects LinkedIn, Naukri, Apna, and Internshala privately to your account, skips listings you already saw, submits portal applications in the background, and emails HR with your tailored CV.
              </p>

              {authError && (
                <div className="p-3.5 bg-white border border-[#B91C1C]/30 rounded-md text-xs text-[#B91C1C]">
                  {authError}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-4 pt-1">
                <button
                  type="button"
                  onClick={handleSignIn}
                  disabled={signingIn}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50"
                >
                  {signingIn && <Loader2 className="w-4 h-4 animate-spin" />}
                  Continue with Google
                </button>
                <span className="text-xs text-[#71717A]">Strictly private per-account workspace</span>
              </div>
            </div>

            <div className="lg:col-span-5 bg-white border border-[#E4E4E7] rounded-lg p-6 space-y-4">
              <div className="text-sm font-semibold text-[#18181B] border-b border-[#E4E4E7] pb-3">
                How It Works
              </div>
              <ol className="space-y-3.5 text-xs">
                {[
                  ['1. Upload Your CV', 'One-time setup so every match and answer reflects your real background.'],
                  ['2. Sync Job Portals', '1-click Chrome Sync connects LinkedIn, Naukri, Apna & Internshala cleanly.'],
                  ['3. Find Fresh Jobs', 'Never shows repeat or already-applied roles.'],
                  ['4. Hands-Free Auto-Apply', 'Applies on the portal, then automatically emails HR with your tailored CV.'],
                  ['5. Track Follow-Ups & Interviews', 'Send 1-click follow-ups, call/WhatsApp recruiters, and prep for interviews.'],
                ].map(([title, desc]) => (
                  <li key={title} className="space-y-0.5">
                    <div className="font-semibold text-[#18181B]">{title}</div>
                    <div className="text-[#52525B]">{desc}</div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // Exact counts for the 6 sidebar tabs
  const unappliedIdSet = new Set(
    jobs
      .filter(
        (j) =>
          !['applied', 'screening', 'interview', 'offer', 'signed', 'rejected', 'withdrawn'].includes(
            j.stage
          )
      )
      .map((j) => j.id)
  );
  const activeQueuedCount = queuedJobIds.filter((id) => unappliedIdSet.has(id)).length;
  const followUpCount = jobs.filter((j) => j.stage === 'applied').length;
  const interviewCount = jobs.filter(
    (j) => ['screening', 'interview', 'offer', 'signed'].includes(j.stage) || Boolean(j.interviewPrep)
  ).length;

  const connectedJobPortals = portalSessions.filter((p) => p.connected && p.key !== 'google');
  const connectedPortalNames = connectedJobPortals.map((p) => p.name);

  // Clean primary sidebar navigation
  const navItems: Array<{
    id: PrimaryTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
  }> = [
    { id: 'overview', label: 'Home', icon: Home },
    { id: 'discover', label: 'Find Jobs', icon: Search },
    { id: 'queue', label: 'Apply Queue', icon: ListChecks, count: activeQueuedCount },
    { id: 'followups', label: 'Follow-Ups', icon: MailCheck, count: followUpCount },
    { id: 'interviews', label: 'Interviews', icon: MessageSquare, count: interviewCount },
    { id: 'logs', label: 'Logs', icon: ScrollText },
    { id: 'android_preview', label: 'Android Preview', icon: Smartphone },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const breadcrumbLabel =
    activeView === 'overview'
      ? 'Home'
      : activeView === 'discover'
        ? 'Find Jobs'
        : activeView === 'queue'
          ? 'Apply Queue'
          : activeView === 'followups'
            ? 'Follow-Ups'
            : activeView === 'interviews'
              ? 'Interviews'
              : activeView === 'logs'
                ? 'Logs'
                : activeView === 'android_preview'
                  ? 'Android Preview'
                  : activeView === 'settings'
                  ? 'Settings'
                  : activeView === 'profile'
                    ? 'Profile & CV'
                    : selectedJob
                      ? `${selectedJob.company} — ${selectedJob.title}`
                      : 'CV & Cover Letter';

  if (isMobileRoute) {
    return (
      <AndroidAppPreview
        fullScreen
        accountEmail={user.email || ''}
        profile={profile || createEmptyProfile(user.uid, user.email || '', user.displayName || '')}
        jobs={jobs}
        queuedJobIds={queuedJobIds}
        followUpRecords={followUpRecords}
        onSendFollowUp={async (job) => {
          setIsMobileRoute(false);
          if (typeof window !== 'undefined') window.history.replaceState({}, '', '/');
          openJobStudio(job.id);
        }}
        onMarkReplied={async (job) => {
          await handleUpdateFollowUpRecord(job.id, { responded: true });
        }}
        onAddToQueue={handleAddToQueue}
        onMarkAppliedAndMailed={(job) =>
          handleCompleteApplication(job, { portalApplied: true, emailSent: true })
        }
        onUpdateMapsFirestore={handleUpdateMapsFirestore}
        onOpenSettings={() => {
          setIsMobileRoute(false);
          if (typeof window !== 'undefined') window.history.replaceState({}, '', '/');
          setActiveView('settings');
        }}
        onExitFullScreen={() => {
          setIsMobileRoute(false);
          if (typeof window !== 'undefined') window.history.replaceState({}, '', '/');
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#F8F9FA] flex">
      {/* Desktop Sidebar (240px — exact 6 clean tabs) */}
      <aside className="no-print hidden lg:flex lg:flex-col w-[240px] shrink-0 bg-white border-r border-[#E4E4E7] sticky top-0 h-screen">
        <div className="px-5 py-4 border-b border-[#E4E4E7]">
          <button
            type="button"
            onClick={() => setActiveView('overview')}
            className="text-left"
          >
            <div className="text-base font-bold tracking-tight text-[#18181B] font-display leading-tight">
              A&amp;I Advisory
            </div>
            <div className="text-[11px] text-[#71717A] font-medium">
              Career Consultancy
            </div>
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active =
              activeView === item.id ||
              (activeView === 'profile' && item.id === 'settings') ||
              (activeView === 'studio' && item.id === 'followups');
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveView(item.id);
                  setSelectedJobId(null);
                }}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#F1F5F9] text-[#0F172A]'
                    : 'text-[#52525B] hover:text-[#18181B] hover:bg-[#F8F9FA]'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.count !== undefined && item.count > 0 && (
                  <span className="text-xs font-mono tabular-nums text-[#71717A]">{item.count}</span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#E4E4E7] space-y-2.5">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[#18181B] truncate">
              {user.displayName || 'Candidate'}
            </div>
            <div className="text-[11px] text-[#71717A] truncate">{user.email}</div>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={signingIn}
              onClick={() => void handleSwitchAccount()}
              className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${signingIn ? 'animate-spin' : ''}`} />
              Switch
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#52525B] hover:text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
            >
              <LogOut className="w-3 h-3" />
              Sign out
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="no-print fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-64 max-w-[80vw] bg-white h-full border-r border-[#E4E4E7] flex flex-col z-10">
            <div className="px-5 py-4 border-b border-[#E4E4E7] flex items-center justify-between">
              <div>
                <div className="text-base font-bold font-display text-[#18181B]">A&amp;I Advisory</div>
                <div className="text-[11px] text-[#71717A]">Career Consultancy</div>
              </div>
              <button
                type="button"
                aria-label="Close menu"
                onClick={() => setMobileNavOpen(false)}
                className="p-1 text-[#52525B]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveView(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2 text-sm font-medium rounded-md ${
                      active ? 'bg-[#F1F5F9] text-[#0F172A]' : 'text-[#52525B]'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="w-4 h-4" />
                      {item.label}
                    </span>
                    {item.count !== undefined && item.count > 0 && (
                      <span className="text-xs font-mono tabular-nums">{item.count}</span>
                    )}
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-[#E4E4E7] grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false);
                  void handleSwitchAccount();
                }}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md"
              >
                <RefreshCw className="w-3 h-3" />
                Switch
              </button>
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#52525B] border border-[#E4E4E7] rounded-md"
              >
                <LogOut className="w-3 h-3" />
                Sign out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {gmpQuotaExceeded && (
          <div className="no-print bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
            <span>
              Google Maps Platform quota reached. If you are the app owner, visit{' '}
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-amber-950 hover:text-amber-800"
              >
                maps developer site
              </a>{' '}
              for instructions to update your account.
            </span>
          </div>
        )}
        {/* Clean Single-Row Top Bar */}
        <header className="no-print sticky top-0 z-20 bg-white border-b border-[#E4E4E7] px-4 sm:px-8 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open menu"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-[#52525B] hover:text-[#18181B]"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm text-[#52525B] truncate">
              <span className="font-medium text-[#18181B]">{BRAND_NAME}</span>
              <span className="mx-2 text-[#D4D4D8]" aria-hidden="true">/</span>
              <span className="truncate">{breadcrumbLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {llmUsage && (() => {
              const latest = llmUsage.recentCalls?.[0];
              const isFallback = Boolean(latest?.ok && latest?.fallbackUsed);
              const isErr = !llmUsage.configured || llmUsage.status === 'error' || llmUsage.status === 'rate_limited' || llmUsage.status === 'offline';
              const isRunning = llmUsage.status === 'running';
              const providerLabel =
                latest?.ok && latest?.provider
                  ? latest.provider === 'openrouter'
                    ? 'OpenRouter'
                    : latest.provider === 'freellmapi'
                      ? 'FreeLLMAPI'
                      : 'Gemini'
                  : llmUsage.activeProvider === 'openrouter'
                    ? 'OpenRouter'
                    : llmUsage.activeProvider === 'freellmapi'
                      ? 'FreeLLMAPI'
                      : 'Gemini';

              const pillStyle = isErr
                ? 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                : isFallback
                  ? 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100';

              const dotColor = isErr
                ? 'bg-red-500'
                : isFallback
                  ? 'bg-amber-500'
                  : isRunning
                    ? 'bg-blue-500 animate-pulse'
                    : 'bg-emerald-500';

              const label = !llmUsage.configured
                ? 'API Offline'
                : isErr
                  ? `API Error (${providerLabel})`
                  : isFallback
                    ? `Fallback · ${providerLabel}`
                    : `API Live · ${providerLabel}`;

              const title = llmUsage.lastErrorMessage
                ? `Last error: ${llmUsage.lastErrorMessage} (Click to configure in Settings)`
                : `${label} · Model: ${llmUsage.lastModelUsed || llmUsage.model} (Click to configure in Settings)`;

              return (
                <button
                  type="button"
                  onClick={() => setActiveView('settings')}
                  title={title}
                  className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${pillStyle}`}
                >
                  <span className={`w-2 h-2 rounded-full ${dotColor}`} />
                  {label}
                </button>
              );
            })()}
            <button
              type="button"
              onClick={() => setActiveView('profile')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                activeView === 'profile'
                  ? 'bg-[#F1F5F9] text-[#0F172A] border-[#0F172A]/20'
                  : 'text-[#18181B] border-[#E4E4E7] hover:bg-[#F8F9FA]'
              }`}
            >
              <UserCheck className="w-3.5 h-3.5" />
              Profile &amp; CV
            </button>
            <button
              type="button"
              aria-label={settings.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              onClick={() => void handleToggleTheme()}
              className="p-2 text-[#52525B] hover:text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
            >
              {settings.theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>

        {/* Global Auto-Apply Control Strip + Collapsible Live Chromium Screen */}
        <BackgroundApplyBar
          isRunning={autoApply.isRunning}
          isPaused={autoApply.isPaused}
          activeJob={autoApply.activeJob}
          phase={autoApply.phase}
          statusMessage={autoApply.statusMessage}
          progress={autoApply.progress}
          banner={autoApply.banner}
          activeSession={autoApply.activeSession}
          liveViewOpen={autoApply.liveViewOpen}
          busy={autoApply.modalBusy}
          interactionError={autoApply.interactionError}
          llmUsage={autoApply.llmUsage}
          onToggleLiveView={() => autoApply.setLiveViewOpen((v) => !v)}
          onTogglePause={autoApply.togglePause}
          onStop={() => void autoApply.stopGracefully()}
          onForceStop={() => void autoApply.forceStopNow()}
          onInteract={autoApply.interactModal}
          onContinue={autoApply.resumeAfterOtp}
          onMarkPortalDone={autoApply.markPortalAppliedManually}
          onSkipJob={autoApply.skipCurrentJob}
          onDismissBanner={autoApply.dismissBanner}
          onDismissInteractionError={autoApply.dismissInteractionError}
          onOpenLogs={() => setActiveView('logs')}
        />

        <main className="flex-1 px-4 sm:px-8 py-8">
          {workspaceError && (
            <div className="no-print max-w-5xl mx-auto mb-6 p-4 bg-white border border-[#B91C1C]/30 rounded-md text-xs text-[#B91C1C]">
              {workspaceError}
            </div>
          )}

          {loadingWorkspace || !profile ? (
            <div className="max-w-5xl mx-auto py-16 flex items-center justify-center gap-2.5 text-sm text-[#52525B]">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading your private workspace...</span>
            </div>
          ) : (
            <>
              {activeView === 'overview' && (
                <OverviewView
                  profile={profile}
                  profileReady={profileReady}
                  jobs={jobs}
                  queuedJobIds={queuedJobIds}
                  followUpRecords={followUpRecords}
                  connectedPortalCount={connectedJobPortals.length}
                  connectedPortalNames={connectedPortalNames}
                  isAutoApplying={autoApply.isRunning}
                  autopilotBusy={autopilotBusy}
                  autopilotNotice={autopilotNotice}
                  masterMemoryRefreshTick={masterMemoryRefreshTick}
                  onRunMasterAutopilot={() => void handleRunMasterAutopilot()}
                  onStartAutoApplyAll={(targetJobs) => void autoApply.startAutoApply(targetJobs)}
                  onNavigate={(v) => setActiveView(v)}
                  onOpenJob={openJobStudio}
                />
              )}

              {activeView === 'profile' && (
                <div className="max-w-5xl mx-auto space-y-4">
                  <button
                    type="button"
                    onClick={() => setActiveView('overview')}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#52525B] hover:text-[#18181B]"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Back to Home
                  </button>
                  <ProfileView
                    profile={profile}
                    profileExists={profileExists}
                    onSave={handleSaveProfile}
                  />
                </div>
              )}

              <div className={activeView === 'discover' ? 'block' : 'hidden'}>
                <DiscoverView
                  profile={profile}
                  jobs={jobs}
                  settings={settings}
                  queuedJobIds={queuedJobIds}
                  isAutoApplying={autoApply.isRunning}
                  onUpdateSavedDiscovery={handleUpdateSavedDiscovery}
                  onCreateJob={handleCreateJob}
                  onAddToQueue={handleAddToQueue}
                  onAutoApplyLead={handleAutoApplyLead}
                  onMarkAppliedAndEmail={async (input) => {
                    if (!user) return;
                    const jobId = await createJobRecord(user.uid, input);
                    await updateJobOutcome(user.uid, jobId, {
                      stage: 'applied',
                      appliedDate: todayIso(),
                    });
                    setSelectedJobId(jobId);
                    setStudioInitialTab('studio');
                    setStudioAutoFocusEmail(true);
                    setActiveView('studio');
                  }}
                  onFlagLead={handleFlagDiscoveredLead}
                  onOpenQueue={() => setActiveView('queue')}
                  onOpenSettings={() => setActiveView('settings')}
                />
              </div>

              {activeView === 'queue' && (
                <ApplyQueueView
                  jobs={jobs}
                  queuedJobIds={queuedJobIds}
                  followUpRecords={followUpRecords}
                  profile={profile}
                  profileReady={profileReady}
                  isAutoApplying={autoApply.isRunning}
                  activeJobId={autoApply.activeJob?.id || null}
                  activePhase={autoApply.phase}
                  queuedRunIds={autoApply.queuedRunIds}
                  jobOutcomes={autoApply.jobOutcomes}
                  activityLog={autoApply.activityLog}
                  masterMemoryRefreshTick={masterMemoryRefreshTick}
                  flaggedJobs={flaggedJobs}
                  onOpenLiveView={() => autoApply.setLiveViewOpen(true)}
                  onStartAutoApplyAll={(targetJobs) => void autoApply.startAutoApply(targetJobs)}
                  onStartAutoApplyOne={(job) => void autoApply.startAutoApply([job])}
                  onCancelQueuedRunJob={autoApply.cancelQueuedRunJob}
                  onClearActivityLog={autoApply.clearActivityLog}
                  onAddToQueue={handleAddToQueue}
                  onRemoveFromQueue={handleRemoveFromQueue}
                  onClearQueue={handleClearQueue}
                  onClearAll={handleClearAllQueue}
                  onMarkAppliedManual={(job) =>
                    handleCompleteApplication(job, { portalApplied: true, emailSent: false })
                  }
                  onDeleteJob={handleDeleteJob}
                  onOpenJob={openJobStudio}
                  onGoDiscover={() => setActiveView('discover')}
                  onGoProfile={() => setActiveView('profile')}
                  onRunMasterAutopilot={() => void handleRunMasterAutopilot()}
                  autopilotBusy={autopilotBusy}
                  onRetryFlaggedJob={handleRetryFlaggedJob}
                  onMarkFlaggedApplied={handleMarkFlaggedApplied}
                  onDismissFlaggedJob={handleDismissFlaggedJob}
                  onClearFlaggedJobs={handleClearFlaggedJobs}
                />
              )}

              {activeView === 'followups' && (
                <FollowUpsView
                  profile={profile}
                  jobs={jobs}
                  settings={settings}
                  followUpRecords={followUpRecords}
                  smtpFromAddress={smtpFromAddress}
                  onUpdateFollowUpRecord={handleUpdateFollowUpRecord}
                  onUpdateOutcome={handleUpdateOutcome}
                  onOpenJob={openJobStudio}
                  onDeleteJob={handleDeleteJob}
                  onGoInterviews={() => setActiveView('interviews')}
                  onGoQueue={() => setActiveView('queue')}
                  onOpenLogs={() => setActiveView('logs')}
                />
              )}

              {activeView === 'interviews' && (
                <InterviewHubView
                  jobs={jobs}
                  onOpenJob={openJobStudio}
                  onGoFollowUps={() => setActiveView('followups')}
                />
              )}

              {activeView === 'logs' && <LogsView />}

              {activeView === 'android_preview' && (
                <AndroidAppPreview
                  accountEmail={user.email || ''}
                  profile={profile}
                  jobs={jobs}
                  queuedJobIds={queuedJobIds}
                  followUpRecords={followUpRecords}
                  onSendFollowUp={async (job) => {
                    openJobStudio(job.id);
                  }}
                  onMarkReplied={async (job) => {
                    await handleUpdateFollowUpRecord(job.id, { responded: true });
                  }}
                  onAddToQueue={handleAddToQueue}
                  onMarkAppliedAndMailed={(job) =>
                    handleCompleteApplication(job, { portalApplied: true, emailSent: true })
                  }
                  onUpdateMapsFirestore={handleUpdateMapsFirestore}
                  onOpenSettings={() => setActiveView('settings')}
                />
              )}

              {activeView === 'settings' && (
                <SettingsView
                  settings={settings}
                  profile={profile}
                  profileReady={profileReady}
                  jobs={jobs}
                  accountEmail={user.email || ''}
                  onSwitchAccount={handleSwitchAccount}
                  onOpenProfile={() => setActiveView('profile')}
                  onSaveSettings={handleSaveSettings}
                  onSaveProfile={handleSaveProfile}
                  onImportJobs={handleImportJobs}
                  onPortalsChanged={setPortalSessions}
                  onClearWorkspaceData={handleClearWorkspaceData}
                />
              )}

              {activeView === 'studio' && selectedJob && (
                <ApplicationStudioView
                  profile={profile}
                  profileReady={profileReady}
                  job={selectedJob}
                  settings={settings}
                  initialTab={studioInitialTab}
                  autoFocusEmail={studioAutoFocusEmail}
                  onClearStudioIntent={() => {
                    setStudioInitialTab(null);
                    setStudioAutoFocusEmail(false);
                  }}
                  onBack={() =>
                    setActiveView(selectedJob.stage === 'applied' ? 'followups' : 'queue')
                  }
                  onGoProfile={() => setActiveView('profile')}
                  onSaveEvaluation={handleSaveEvaluation}
                  onSaveTailoredPackage={handleSaveTailoredPackage}
                  onSaveReviewAudit={handleSaveReviewAudit}
                  onSaveInterviewPrep={handleSaveInterviewPrep}
                  onUpdateOutcome={handleUpdateOutcome}
                  onEmailSent={handleMarkEmailSentFromStudio}
                  onSkipEmailToFollowUp={handleSkipEmailFromStudio}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Fallback OTP Popup Modal only if Live Screen is collapsed when verification triggers */}
      <OtpVerificationModal
        open={autoApply.otpModalOpen && !autoApply.liveViewOpen && !otpModalHiddenManually}
        job={autoApply.activeJob}
        session={autoApply.activeSession}
        busy={autoApply.modalBusy}
        onInteract={autoApply.interactModal}
        onContinue={autoApply.resumeAfterOtp}
        onMarkPortalDone={autoApply.markPortalAppliedManually}
        onSkipJob={autoApply.skipCurrentJob}
        onMinimize={() => setOtpModalHiddenManually(true)}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ConsultancyWorkspace />
    </ErrorBoundary>
  );
}
