import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  CornerDownLeft,
  Download,
  FileText,
  History,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Moon,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  pipelineApi,
  type AgentSessionSnapshot,
  type DiscoveryHistorySummary,
  type LlmSettingsSummary,
  type ModulesStatusResponse,
  type PortalLoginKey,
  type PortalSessionStatus,
  type PrimaryLlmPreference,
} from '../lib/pipelineApi';
import type { NewJobInput } from '../lib/store';
import type {
  CandidateProfile,
  JobApplication,
  WorkspaceSettings,
} from '../types/cadence';

interface SettingsViewProps {
  settings: WorkspaceSettings;
  profile: CandidateProfile;
  profileReady: boolean;
  jobs: JobApplication[];
  accountEmail: string;
  onSwitchAccount: () => Promise<void>;
  onOpenProfile: () => void;
  onSaveSettings: (updated: WorkspaceSettings) => Promise<void>;
  onSaveProfile: (updated: CandidateProfile) => Promise<void>;
  onImportJobs: (jobs: NewJobInput[]) => Promise<number>;
  onPortalsChanged?: (portals: PortalSessionStatus[]) => void;
  onClearWorkspaceData: (scope: 'jobs_and_queue' | 'factory_reset') => Promise<{ deletedJobs: number }>;
}

export function SettingsView({
  settings,
  profile,
  profileReady,
  jobs,
  accountEmail,
  onSwitchAccount,
  onOpenProfile,
  onSaveSettings,
  onSaveProfile,
  onImportJobs,
  onPortalsChanged,
  onClearWorkspaceData,
}: SettingsViewProps) {
  const [draft, setDraft] = useState<WorkspaceSettings>(settings);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const [serverStatus, setServerStatus] = useState<ModulesStatusResponse | null>(null);
  const [testingSmtp, setTestingSmtp] = useState(false);
  const [smtpResult, setSmtpResult] = useState<string | null>(null);

  const [portalSessions, setPortalSessions] = useState<PortalSessionStatus[]>([]);
  const [loadingPortals, setLoadingPortals] = useState(true);
  const [llmSettings, setLlmSettings] = useState<LlmSettingsSummary | null>(null);
  const [llmPref, setLlmPref] = useState<PrimaryLlmPreference>('auto');
  const [freeLlmKeyInput, setFreeLlmKeyInput] = useState('');
  const [freeLlmBaseUrlInput, setFreeLlmBaseUrlInput] = useState('https://api.freellmapi.com/v1');
  const [cloudflareTunnelUrlInput, setCloudflareTunnelUrlInput] = useState('');
  const [openRouterKeyInput, setOpenRouterKeyInput] = useState('');
  const [geminiKeyInput, setGeminiKeyInput] = useState('');
  const [savingLlm, setSavingLlm] = useState(false);
  const [llmNotice, setLlmNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [portalLoadError, setPortalLoadError] = useState<string | null>(null);
  const [disconnectingKey, setDisconnectingKey] = useState<PortalLoginKey | null>(null);

  // Chrome Sync v2.0 7-day Sync Code & Verified ZIP Download
  const [syncCode, setSyncCode] = useState('');
  const [issuingCode, setIssuingCode] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [downloadingExtension, setDownloadingExtension] = useState(false);

  // Clean Inline Sign-In Modal Fallback (opens right inside Settings, never navigates away)
  const [loginModalPortal, setLoginModalPortal] = useState<PortalSessionStatus | null>(null);
  const [loginSession, setLoginSession] = useState<AgentSessionSnapshot | null>(null);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginInput, setLoginInput] = useState('');
  const [maskInput, setMaskInput] = useState(true);
  const [verifyingLogin, setVerifyingLogin] = useState(false);
  const loginSessionIdRef = useRef<string | null>(null);

  // Persistent Discovery History Log summary
  const [historySummary, setHistorySummary] = useState<DiscoveryHistorySummary | null>(null);
  const [clearingHistory, setClearingHistory] = useState(false);

  // Inline 2-step Clear Data confirmation (zero window.confirm)
  const [confirmClearScope, setConfirmClearScope] = useState<'jobs_and_queue' | 'factory_reset' | null>(null);
  const [clearingWorkspace, setClearingWorkspace] = useState(false);

  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [importingBackup, setImportingBackup] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const loadLlmSettings = async () => {
    try {
      const { data } = await pipelineApi.getLlmSettings();
      setLlmSettings(data);
      setLlmPref(data.primaryProviderPreference);
      setFreeLlmBaseUrlInput(data.freeLlmBaseUrl || 'https://api.freellmapi.com/v1');
      setCloudflareTunnelUrlInput(data.cloudflareTunnelUrl || '');
    } catch {
      // ignore initial load error
    }
  };

  async function handleSaveAndTestLlm(e: React.FormEvent) {
    e.preventDefault();
    setSavingLlm(true);
    setLlmNotice(null);
    try {
      const { data: updated } = await pipelineApi.saveLlmSettings({
        primaryProviderPreference: llmPref,
        freeLlmApiKey: freeLlmKeyInput.trim() || undefined,
        freeLlmBaseUrl: freeLlmBaseUrlInput.trim() || undefined,
        cloudflareTunnelUrl: cloudflareTunnelUrlInput.trim(),
        openRouterApiKey: openRouterKeyInput.trim() || undefined,
        geminiApiKey: geminiKeyInput.trim() || undefined,
        runHealthTest: true,
      });
      setLlmSettings(updated);
      setFreeLlmKeyInput('');
      setOpenRouterKeyInput('');
      setGeminiKeyInput('');
      if (updated.healthTest) {
        setLlmNotice({
          tone: updated.healthTest.ok ? 'ok' : 'err',
          text: updated.healthTest.ok
            ? `Live API verified (${updated.healthTest.provider} · ${updated.healthTest.model}) in ${updated.healthTest.latencyMs}ms.`
            : `API test failed: ${updated.healthTest.message}`,
        });
      } else {
        setLlmNotice({ tone: 'ok', text: 'API settings saved.' });
      }
    } catch (err) {
      setLlmNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Failed to save API settings.',
      });
    } finally {
      setSavingLlm(false);
    }
  }

  const loadPortals = async () => {
    setLoadingPortals(true);
    setPortalLoadError(null);
    try {
      const list = await pipelineApi.getAgentPortals();
      setPortalSessions(list);
      onPortalsChanged?.(list);
    } catch (err) {
      setPortalLoadError(
        err instanceof Error ? err.message : 'Could not check connected portals right now.'
      );
    } finally {
      setLoadingPortals(false);
    }
  };

  const loadHistory = async () => {
    try {
      const { data } = await pipelineApi.getDiscoveryHistory();
      setHistorySummary(data);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadPortals();
    void loadLlmSettings();
    void loadHistory();
    void pipelineApi
      .getModulesStatus()
      .then((res) => setServerStatus(res))
      .catch(() => undefined);
  }, [accountEmail]);

  // Auto-refresh connected portals when returning from Chrome Sync popup or receiving live relay event
  useEffect(() => {
    const handleRefreshOnReturn = () => {
      if (document.visibilityState === 'visible') {
        void loadPortals();
      }
    };
    const handleChromeSyncComplete = (evt: Event) => {
      const detail = (
        evt as CustomEvent<{ portals?: PortalSessionStatus[]; importedCount?: number }>
      ).detail;
      if (detail && Array.isArray(detail.portals)) {
        setPortalSessions(detail.portals);
        onPortalsChanged?.(detail.portals);
        const connectedNames = detail.portals.filter((p) => p.connected).map((p) => p.name);
        setNotice({
          tone: connectedNames.length > 0 ? 'ok' : 'err',
          text:
            connectedNames.length > 0
              ? `Chrome Sync completed (${detail.importedCount || 0} cookies). Connected: ${connectedNames.join(', ')}.`
              : 'Chrome Sync finished, but no signed-in portal was found in Chrome yet.',
        });
      } else {
        void loadPortals();
      }
    };
    window.addEventListener('focus', handleRefreshOnReturn);
    document.addEventListener('visibilitychange', handleRefreshOnReturn);
    window.addEventListener('ai-chrome-sync-complete', handleChromeSyncComplete);
    return () => {
      window.removeEventListener('focus', handleRefreshOnReturn);
      document.removeEventListener('visibilitychange', handleRefreshOnReturn);
      window.removeEventListener('ai-chrome-sync-complete', handleChromeSyncComplete);
    };
  }, [accountEmail]);

  useEffect(() => {
    return () => {
      const sid = loginSessionIdRef.current;
      if (sid) {
        loginSessionIdRef.current = null;
        void pipelineApi.closeAgentSession(sid);
      }
    };
  }, []);

  useEffect(() => {
    const sid = loginSession?.sessionId;
    if (!sid) return;
    const timer = window.setInterval(() => {
      void pipelineApi
        .getAgentSession(sid)
        .then((snap) => setLoginSession(snap))
        .catch(() => undefined);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [loginSession?.sessionId]);

  async function handleDownloadExtension() {
    setDownloadingExtension(true);
    setNotice(null);
    try {
      const filename = await pipelineApi.downloadChromeExtension(accountEmail);
      setNotice({
        tone: 'ok',
        text: `Downloaded ${filename}. Unzip it, then load the ai-chrome-sync folder in chrome://extensions.`,
      });
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Could not download Chrome Sync v2.',
      });
    } finally {
      setDownloadingExtension(false);
    }
  }

  async function handleGenerateSyncCode() {
    setIssuingCode(true);
    setNotice(null);
    try {
      const { data } = await pipelineApi.issueSyncToken(accountEmail);
      setSyncCode(data.token);
      setCopiedCode(false);
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Could not generate Sync Code.',
      });
    } finally {
      setIssuingCode(false);
    }
  }

  async function handleCopySyncCode() {
    if (!syncCode) return;
    try {
      await navigator.clipboard.writeText(syncCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // ignore clipboard restrictions
    }
  }

  async function openSignInModal(portal: PortalSessionStatus) {
    setNotice(null);
    setLoginModalPortal(portal);
    setLoginLoading(true);
    setLoginInput('');
    const prev = loginSessionIdRef.current;
    if (prev) {
      loginSessionIdRef.current = null;
      await pipelineApi.closeAgentSession(prev).catch(() => undefined);
    }
    try {
      const { data } = await pipelineApi.startAgentSession({
        url: portal.loginUrl,
        mode: 'portal_login',
        goal: `Sign in to ${portal.name} for ${accountEmail}`,
        accountEmail,
        profile,
      });
      loginSessionIdRef.current = data.sessionId;
      setLoginSession(data);
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : `Could not open sign-in screen for ${portal.name}.`,
      });
      setLoginModalPortal(null);
    } finally {
      setLoginLoading(false);
    }
  }

  async function closeSignInModal() {
    const sid = loginSessionIdRef.current;
    loginSessionIdRef.current = null;
    setLoginModalPortal(null);
    setLoginSession(null);
    setLoginInput('');
    if (sid) {
      await pipelineApi.closeAgentSession(sid).catch(() => undefined);
    }
  }

  async function handleModalImageClick(e: React.MouseEvent<HTMLImageElement>) {
    if (!loginSession || loginBusy) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = loginSession.viewport.width / rect.width;
    const scaleY = loginSession.viewport.height / rect.height;
    const x = Math.round((e.clientX - rect.left) * scaleX);
    const y = Math.round((e.clientY - rect.top) * scaleY);
    setLoginBusy(true);
    try {
      const { data } = await pipelineApi.interactAgentSession(loginSession.sessionId, {
        type: 'click',
        x,
        y,
      });
      setLoginSession(data);
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleModalSendText(pressEnter: boolean) {
    if (!loginSession || !loginInput.trim() || loginBusy) return;
    const val = loginInput;
    setLoginInput('');
    setLoginBusy(true);
    try {
      const { data } = await pipelineApi.interactAgentSession(loginSession.sessionId, {
        type: 'type',
        text: val,
        pressEnter,
        sensitive: maskInput,
      });
      setLoginSession(data);
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleDoneSaveConnection() {
    if (!loginModalPortal) return;
    setVerifyingLogin(true);
    setNotice(null);
    try {
      const { data: updated } = await pipelineApi.saveAndVerifyAgentPortals(
        loginModalPortal.key,
        accountEmail
      );
      setPortalSessions(updated);
      onPortalsChanged?.(updated);
      const isNowConnected = updated.find((p) => p.key === loginModalPortal.key)?.connected;
      await closeSignInModal();
      setNotice({
        tone: isNowConnected ? 'ok' : 'err',
        text: isNowConnected
          ? `${loginModalPortal.name} is now connected for ${accountEmail}.`
          : `Could not confirm ${loginModalPortal.name} login yet. Use 1-Click Chrome Sync above for instant login.`,
      });
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Could not verify portal login.',
      });
    } finally {
      setVerifyingLogin(false);
    }
  }

  async function handleDisconnectPortal(portal: PortalSessionStatus) {
    setDisconnectingKey(portal.key);
    setNotice(null);
    try {
      await pipelineApi.clearAgentPortalCookies(portal.key);
      await pipelineApi.deleteAgentCredentials(portal.key);
      await loadPortals();
      setNotice({ tone: 'ok', text: `Disconnected ${portal.name}.` });
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : `Could not disconnect ${portal.name}.`,
      });
    } finally {
      setDisconnectingKey(null);
    }
  }

  async function handleSavePreferences(e: React.FormEvent) {
    e.preventDefault();
    setSavingPrefs(true);
    setNotice(null);
    try {
      await onSaveSettings(draft);
      setNotice({ tone: 'ok', text: 'Email and WhatsApp preferences saved.' });
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Could not save preferences.',
      });
    } finally {
      setSavingPrefs(false);
    }
  }

  async function handleTestSmtp() {
    setTestingSmtp(true);
    setSmtpResult(null);
    try {
      const { data } = await pipelineApi.testSmtp();
      setSmtpResult(`Connected cleanly via ${data.host} (${data.fromAddress}).`);
    } catch (err) {
      setSmtpResult(err instanceof Error ? err.message : 'SMTP connection failed.');
    } finally {
      setTestingSmtp(false);
    }
  }

  async function handleClearHistory(keepApplied: boolean) {
    setClearingHistory(true);
    setNotice(null);
    try {
      const { data } = await pipelineApi.clearDiscoveryHistory(keepApplied);
      await loadHistory();
      setNotice({
        tone: 'ok',
        text: keepApplied
          ? `Cleared ${data.removedCount} previously seen listings while keeping your ${data.remainingCount} applied jobs protected.`
          : `Cleared all ${data.removedCount} history records.`,
      });
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Could not reset seen jobs history.',
      });
    } finally {
      setClearingHistory(false);
    }
  }

  async function handleExecuteWorkspaceClear(scope: 'jobs_and_queue' | 'factory_reset') {
    setClearingWorkspace(true);
    setNotice(null);
    try {
      const res = await onClearWorkspaceData(scope);
      if (scope === 'factory_reset') {
        await pipelineApi.clearDiscoveryHistory(false).catch(() => undefined);
      }
      await loadPortals();
      await loadHistory();
      setConfirmClearScope(null);
      setNotice({
        tone: 'ok',
        text:
          scope === 'factory_reset'
            ? `Workspace reset cleanly (${res.deletedJobs} jobs cleared).`
            : `Cleared ${res.deletedJobs} saved jobs and emptied your Apply Queue.`,
      });
    } catch (err) {
      setNotice({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Could not clear data.',
      });
    } finally {
      setClearingWorkspace(false);
    }
  }

  function handleExportBackup() {
    const payload = {
      exportedAt: new Date().toISOString(),
      accountEmail,
      profile,
      settings,
      jobs,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `AI_Career_Backup_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2500);
  }

  async function handleImportBackup(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportingBackup(true);
    setNotice(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        profile?: CandidateProfile;
        jobs?: NewJobInput[];
      };
      if (parsed.profile) {
        await onSaveProfile(parsed.profile);
      }
      let added = 0;
      if (Array.isArray(parsed.jobs) && parsed.jobs.length > 0) {
        added = await onImportJobs(parsed.jobs);
      }
      setNotice({
        tone: 'ok',
        text: `Backup restored cleanly${added > 0 ? ` (${added} jobs imported)` : ''}.`,
      });
    } catch {
      setNotice({ tone: 'err', text: 'Could not read that backup file. Make sure it is a valid A&I JSON backup.' });
    } finally {
      setImportingBackup(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  const connectedCount = portalSessions.filter((p) => p.connected && p.key !== 'google').length;

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-16">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E4E4E7] pb-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#18181B]">Settings</h1>
          <p className="text-sm text-[#52525B] mt-1">
            Manage your CV profile, connected job portals, email dispatch, and job history in one place.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            const nextTheme: 'light' | 'dark' = draft.theme === 'dark' ? 'light' : 'dark';
            const next = { ...draft, theme: nextTheme };
            setDraft(next);
            void onSaveSettings(next);
          }}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
        >
          {draft.theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          {draft.theme === 'dark' ? 'Light Mode' : 'Dark Mode'}
        </button>
      </div>

      {notice && (
        <div
          className={`p-3.5 rounded-md border text-xs bg-white ${
            notice.tone === 'ok'
              ? 'border-[#15803D]/30 text-[#15803D]'
              : 'border-[#B91C1C]/30 text-[#B91C1C]'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* ANDROID APK DOWNLOAD CARD */}
      <section className="bg-white border border-[#E4E4E7] rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-[#18181B]">Cadence Android App (APK)</h2>
            <span className="px-2 py-0.5 text-[11px] font-medium rounded bg-[#ECFDF5] text-[#15803D]">
              v1.2.0 · Auto-Update Ready
            </span>
          </div>
          <p className="text-xs text-[#52525B]">
            Native Android Companion synced with your Google Account: Overview Dashboard, Calls &amp; WhatsApp + PDF CV, Portal-wise Due &amp; Queue, Gemini API Call Prep, and Backend Logs.
          </p>
        </div>
        <a
          href="/downloads/cadence-android.apk"
          download="Cadence-Career-v1.2.0.apk"
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#15803D] hover:bg-[#166534] rounded-md whitespace-nowrap shrink-0"
        >
          <Download className="w-4 h-4" />
          Download Android APK
        </a>
      </section>

      {/* SECTION 1: YOUR PROFILE & CV + ACTIVE ACCOUNT */}
      <section className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#18181B]">1. Your Profile &amp; CV</h2>
            <p className="text-xs text-[#52525B] mt-0.5">
              All portal sessions, saved jobs, and history are locked strictly to{' '}
              <span className="font-medium text-[#18181B]">{accountEmail}</span>.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={switchingAccount}
              onClick={async () => {
                setSwitchingAccount(true);
                try {
                  await onSwitchAccount();
                } finally {
                  setSwitchingAccount(false);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#52525B] hover:text-[#18181B] border border-[#E4E4E7] rounded-md"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${switchingAccount ? 'animate-spin' : ''}`} />
              Switch Account
            </button>
            <button
              type="button"
              onClick={onOpenProfile}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md"
            >
              <FileText className="w-3.5 h-3.5" />
              {profileReady ? 'Edit Profile & CV' : 'Upload CV Now'}
            </button>
          </div>
        </div>

        <div className="pt-3 border-t border-[#E4E4E7] grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
          <div>
            <div className="text-[#71717A]">Candidate Name</div>
            <div className="font-medium text-[#18181B] mt-0.5">{profile.fullName || 'Not set yet'}</div>
          </div>
          <div>
            <div className="text-[#71717A]">Target Role</div>
            <div className="font-medium text-[#18181B] mt-0.5">
              {profile.hardGates.targetRoles[0] || profile.headline || 'Not set yet'}
            </div>
          </div>
          <div>
            <div className="text-[#71717A]">CV Readiness</div>
            <div className={`font-medium mt-0.5 ${profileReady ? 'text-[#15803D]' : 'text-[#B45309]'}`}>
              {profileReady
                ? `Ready · ${profile.skills.length} skills · ${profile.experiences.length} roles`
                : 'Upload your CV to unlock tailoring'}
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 2: CONNECTED JOB PORTALS (1-CLICK CHROME SYNC v2.0 + SIMPLE FALLBACK) */}
      <section className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#18181B]">
              2. Connected Job Portals ({connectedCount} Active)
            </h2>
            <p className="text-xs text-[#52525B] mt-0.5">
              Find Jobs only pulls openings from portals you connect here. Use Chrome Sync once to link everything cleanly without login errors.
            </p>
          </div>
          <button
            type="button"
            disabled={loadingPortals}
            onClick={() => void loadPortals()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingPortals ? 'animate-spin' : ''}`} />
            Refresh Status
          </button>
        </div>

        {/* 1-Click Chrome Sync v2.1 Card */}
        {/* AI / LLM API Keys & Live Connection */}
        <section className="border border-[#E4E4E7] rounded-lg p-5 space-y-4 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#18181B]">AI / LLM API Keys &amp; Live Status</h2>
              <p className="text-xs text-[#52525B] mt-0.5">
                Configure your API keys directly here without editing <code>.env</code>. Keys are saved locally on this machine.
              </p>
            </div>
            {llmSettings && (
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-full border ${
                  llmSettings.usage.status === 'healthy'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : llmSettings.usage.status === 'error' || llmSettings.usage.status === 'offline'
                      ? 'border-red-200 bg-red-50 text-red-700'
                      : 'border-[#E4E4E7] bg-[#F8F9FA] text-[#52525B]'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    llmSettings.usage.status === 'healthy'
                      ? 'bg-emerald-500'
                      : llmSettings.usage.status === 'error' || llmSettings.usage.status === 'offline'
                        ? 'bg-red-500'
                        : 'bg-amber-500'
                  }`}
                />
                {llmSettings.usage.status.toUpperCase()} · Active: {llmSettings.activeProvider}
              </span>
            )}
          </div>

          {llmSettings?.usage.lastErrorMessage && (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">
              Last API Error: {llmSettings.usage.lastErrorMessage}
            </div>
          )}

          {llmNotice && (
            <div
              className={`text-xs rounded-md px-3 py-2 border ${
                llmNotice.tone === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              {llmNotice.text}
            </div>
          )}

          <form onSubmit={(e) => void handleSaveAndTestLlm(e)} className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-[#52525B]">Primary Provider</label>
              <select
                value={llmPref}
                onChange={(e) => setLlmPref(e.target.value as PrimaryLlmPreference)}
                className="w-full px-3 py-2 text-xs bg-white border border-[#E4E4E7] rounded-md"
              >
                <option value="auto">Auto (FreeLLMAPI → OpenRouter → Gemini)</option>
                <option value="openrouter">OpenRouter (Primary — avoids FreeLLMAPI fallback)</option>
                <option value="freellmapi">Free LLM API (Primary)</option>
                <option value="gemini">Google Gemini (Primary)</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-[#52525B]">
                OpenRouter API Key {llmSettings?.openRouterKeyConfigured ? `(${llmSettings.openRouterKeyMasked})` : '(Not set)'}
              </label>
              <input
                type="password"
                value={openRouterKeyInput}
                onChange={(e) => setOpenRouterKeyInput(e.target.value)}
                placeholder="Paste sk-or-v1-... to set/update"
                className="w-full px-3 py-2 text-xs bg-white border border-[#E4E4E7] rounded-md"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-[#52525B]">
                Free LLM API Key {llmSettings?.freeLlmKeyConfigured ? `(${llmSettings.freeLlmKeyMasked})` : '(Not set)'}
              </label>
              <input
                type="password"
                value={freeLlmKeyInput}
                onChange={(e) => setFreeLlmKeyInput(e.target.value)}
                placeholder="Paste Free LLM API key to set/update"
                className="w-full px-3 py-2 text-xs bg-white border border-[#E4E4E7] rounded-md"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-medium text-[#52525B]">Free LLM Base URL</label>
                {freeLlmBaseUrlInput.includes('127.0.0.1') && (
                  <button
                    type="button"
                    onClick={() => setFreeLlmBaseUrlInput('https://api.freellmapi.com/v1')}
                    className="text-[11px] text-[#0F172A] underline"
                  >
                    Switch to https://api.freellmapi.com/v1
                  </button>
                )}
              </div>
              <input
                type="text"
                value={freeLlmBaseUrlInput}
                onChange={(e) => setFreeLlmBaseUrlInput(e.target.value)}
                placeholder="https://api.freellmapi.com/v1"
                className="w-full px-3 py-2 text-xs bg-white border border-[#E4E4E7] rounded-md"
              />
            </div>

            <div className="space-y-1 md:col-span-2">
              <label className="block text-xs font-medium text-[#52525B]">
                Cloudflare Tunnel URL (Saved in Backend for Mobile &amp; Remote Access)
              </label>
              <input
                type="text"
                value={cloudflareTunnelUrlInput}
                onChange={(e) => setCloudflareTunnelUrlInput(e.target.value)}
                placeholder="https://xxxx.trycloudflare.com (automatically routes FreeLLMAPI remotely)"
                className="w-full px-3 py-2 text-xs bg-white border border-[#E4E4E7] rounded-md"
              />
            </div>

            <div className="space-y-1 md:col-span-2">
              <label className="block text-xs font-medium text-[#52525B]">
                Gemini API Key {llmSettings?.geminiKeyConfigured ? `(${llmSettings.geminiKeyMasked})` : '(Optional)'}
              </label>
              <input
                type="password"
                value={geminiKeyInput}
                onChange={(e) => setGeminiKeyInput(e.target.value)}
                placeholder="Paste AIza... to set/update"
                className="w-full px-3 py-2 text-xs bg-white border border-[#E4E4E7] rounded-md"
              />
            </div>

            <div className="md:col-span-2 flex justify-end">
              <button
                type="submit"
                disabled={savingLlm}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] disabled:opacity-60 rounded-md"
              >
                {savingLlm ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                {savingLlm ? 'Testing Live API...' : 'Save & Test Live API'}
              </button>
            </div>
          </form>
        </section>

        <div className="border border-[#E4E4E7] rounded-lg p-4 bg-[#F8F9FA] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Puzzle className="w-4 h-4 text-[#0F172A]" />
              <span className="text-sm font-semibold text-[#18181B]">
                Recommended: 1-Click Chrome Sync v2.1
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={downloadingExtension}
                onClick={() => void handleDownloadExtension()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] disabled:opacity-60 rounded-md"
              >
                {downloadingExtension ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                {downloadingExtension ? 'Packaging ZIP...' : 'Download Chrome Sync v2.1'}
              </button>
              <button
                type="button"
                disabled={issuingCode}
                onClick={() => void handleGenerateSyncCode()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
              >
                {issuingCode ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                Get 7-Day Sync Code
              </button>
            </div>
          </div>

          <ol className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs text-[#52525B]">
            <li className="bg-white border border-[#E4E4E7] rounded-md p-3">
              <span className="font-semibold text-[#18181B] block mb-0.5">Step 1 · Download &amp; Unzip</span>
              Click Download above and extract the folder on your computer.
            </li>
            <li className="bg-white border border-[#E4E4E7] rounded-md p-3">
              <span className="font-semibold text-[#18181B] block mb-0.5">Step 2 · Load in Chrome</span>
              Open <span className="font-mono text-[11px]">chrome://extensions</span>, turn on Developer Mode, click Load Unpacked.
            </li>
            <li className="bg-white border border-[#E4E4E7] rounded-md p-3">
              <span className="font-semibold text-[#18181B] block mb-0.5">Step 3 · Click Sync Once</span>
              Open the extension icon in Chrome — all your logged-in portals light up green and sync in 1 click.
            </li>
          </ol>

          {syncCode && (
            <div className="flex items-center gap-2 pt-1">
              <input
                type="text"
                readOnly
                value={syncCode}
                className="flex-1 px-3 py-1.5 text-xs font-mono bg-white border border-[#E4E4E7] rounded-md"
              />
              <button
                type="button"
                onClick={() => void handleCopySyncCode()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
              >
                {copiedCode ? <Check className="w-3.5 h-3.5 text-[#15803D]" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedCode ? 'Copied' : 'Copy Code'}
              </button>
            </div>
          )}
        </div>

        {/* Active Connections Summary Bar */}
        {(() => {
          const connectedList = portalSessions.filter((p) => p.connected);
          const totalCookies = connectedList.reduce((acc, p) => acc + (p.cookieCount || 0), 0);
          return (
            <div className="border border-[#E4E4E7] rounded-lg px-4 py-3 bg-[#F8F9FA] flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2
                  className={`w-4 h-4 shrink-0 ${
                    connectedList.length > 0 ? 'text-[#15803D]' : 'text-[#71717A]'
                  }`}
                />
                <span className="font-medium text-[#18181B]">
                  {connectedList.length > 0
                    ? `Active Saved Sessions: ${connectedList.map((p) => p.name).join(', ')}`
                    : loadingPortals
                      ? 'Checking saved portal sessions...'
                      : 'No portals linked for this account yet'}
                </span>
              </div>
              {connectedList.length > 0 && (
                <span className="text-[11px] text-[#52525B]">
                  {totalCookies} cookies saved in backend · stays signed in until expiry
                </span>
              )}
            </div>
          );
        })()}

        {portalLoadError && (
          <div className="border border-[#B91C1C]/30 rounded-lg px-4 py-3 text-xs text-[#B91C1C] flex items-center justify-between gap-3">
            <span>{portalLoadError}</span>
            <button
              type="button"
              onClick={() => void loadPortals()}
              className="px-2.5 py-1 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md bg-white hover:bg-[#F8F9FA]"
            >
              Retry
            </button>
          </div>
        )}

        {/* Clean Portal Status Cards */}
        {loadingPortals && portalSessions.length === 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {[1, 2, 3, 4, 5, 6].map((idx) => (
              <div
                key={idx}
                className="border border-[#E4E4E7] rounded-lg p-4 h-32 animate-pulse bg-[#F8F9FA]"
              />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {portalSessions.map((portal) => {
              const expiryLabel = portal.cookieExpiresAt
                ? new Date(portal.cookieExpiresAt).toLocaleDateString('en-IN', {
                    month: 'short',
                    year: 'numeric',
                  })
                : null;

              return (
                <div
                  key={portal.key}
                  className={`border rounded-lg p-4 flex flex-col justify-between gap-3 ${
                    portal.connected ? 'border-[#15803D]/40' : 'border-[#E4E4E7]'
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-[#18181B]">
                        {portal.name}
                        {portal.key === 'shine' ? (
                          <span className="text-[11px] font-normal text-[#71717A] ml-1.5">Optional</span>
                        ) : null}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 text-xs font-semibold ${
                          portal.connected ? 'text-[#15803D]' : 'text-[#71717A]'
                        }`}
                      >
                        {portal.connected && <CheckCircle2 className="w-3.5 h-3.5" />}
                        {portal.connected ? 'Connected' : 'Not Connected'}
                      </span>
                    </div>
                    <p className="text-xs text-[#52525B] leading-relaxed">
                      {portal.connected
                        ? `Signed in as ${portal.syncedAccountName || portal.syncedAccountEmail || accountEmail || 'Active Account'}`
                        : portal.description}
                    </p>
                    {portal.connected && (
                      <div className="text-[11px] text-[#71717A] font-mono">
                        {portal.cookieCount || 0} saved cookies
                        {expiryLabel ? ` · Valid until ${expiryLabel}` : ' · Auto-saved'}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#E4E4E7]">
                    <button
                      type="button"
                      onClick={() => void openSignInModal(portal)}
                      className="px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
                    >
                      {portal.connected ? 'Re-Sign In' : 'Sign In Here'}
                    </button>

                    {portal.connected && (
                      <button
                        type="button"
                        disabled={disconnectingKey === portal.key}
                        onClick={() => void handleDisconnectPortal(portal)}
                        className="inline-flex items-center gap-1 text-xs text-[#71717A] hover:text-[#B91C1C]"
                      >
                        {disconnectingKey === portal.key ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <LogOut className="w-3 h-3" />
                        )}
                        Disconnect
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* SECTION 3: EMAIL SENDING (SMTP) & CONTACT PREFERENCES */}
      <section className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#18181B]">3. Automatic HR Email (SMTP)</h2>
            <p className="text-xs text-[#52525B] mt-0.5">
              {serverStatus?.smtp.configured
                ? `Ready to send tailored CVs & cover letters from ${serverStatus.smtp.fromAddress}.`
                : 'Add your Gmail App Password in environment settings to enable automatic HR emails.'}
            </p>
          </div>
          <button
            type="button"
            disabled={testingSmtp}
            onClick={() => void handleTestSmtp()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
          >
            {testingSmtp ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
            Test Email Connection
          </button>
        </div>

        {smtpResult && (
          <div className="text-xs text-[#52525B] bg-[#F8F9FA] border border-[#E4E4E7] rounded-md px-3 py-2">
            {smtpResult}
          </div>
        )}

        <form onSubmit={handleSavePreferences} className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[#E4E4E7]">
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#18181B]">Reply-To Email</label>
            <input
              type="email"
              value={draft.defaultReplyToEmail || ''}
              onChange={(e) => setDraft({ ...draft, defaultReplyToEmail: e.target.value })}
              placeholder={accountEmail || 'you@gmail.com'}
              className="w-full px-3 py-2 text-xs border border-[#E4E4E7] rounded-md"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-[#18181B]">WhatsApp Number (for quick recruiter follow-ups)</label>
            <input
              type="text"
              value={draft.whatsappNumber || ''}
              onChange={(e) => setDraft({ ...draft, whatsappNumber: e.target.value })}
              placeholder="+91 98XXXXXXXX"
              className="w-full px-3 py-2 text-xs border border-[#E4E4E7] rounded-md"
            />
          </div>
          <div className="sm:col-span-2 flex justify-end">
            <button
              type="submit"
              disabled={savingPrefs}
              className="px-4 py-1.5 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-45"
            >
              {savingPrefs ? 'Saving...' : 'Save Preferences'}
            </button>
          </div>
        </form>
      </section>

      {/* SECTION 4: SEEN JOBS HISTORY & DATA CONTROLS */}
      <section className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-5">
        <div>
          <h2 className="text-base font-semibold text-[#18181B]">4. Job History &amp; Data Controls</h2>
          <p className="text-xs text-[#52525B] mt-0.5">
            A&amp;I remembers every company + role you have already seen or applied to so the same listing never repeats.
          </p>
        </div>

        {/* Discovery History Log Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-md border border-[#E4E4E7] bg-[#F8F9FA]">
          <div className="flex items-center gap-3">
            <History className="w-4 h-4 text-[#52525B] shrink-0" />
            <div className="text-xs">
              <div className="font-semibold text-[#18181B]">
                Duplicate Protection Active ({historySummary?.totalTracked ?? 0} tracked openings)
              </div>
              <div className="text-[#52525B] font-mono tabular-nums mt-0.5">
                {historySummary?.appliedCount ?? 0} applied · {historySummary?.queuedCount ?? 0} queued ·{' '}
                {historySummary?.seenCount ?? 0} seen · {historySummary?.dismissedCount ?? 0} dismissed
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={clearingHistory}
            onClick={() => void handleClearHistory(true)}
            className="px-3 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45"
          >
            {clearingHistory ? 'Resetting...' : 'Reset Seen Listings (Keep Applied)'}
          </button>
        </div>

        {/* Backup & Clear Data */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-[#E4E4E7]">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportBackup}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
            >
              <Download className="w-3.5 h-3.5" />
              Export Backup
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json"
              onChange={(e) => void handleImportBackup(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={importingBackup}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
            >
              <Upload className="w-3.5 h-3.5" />
              {importingBackup ? 'Restoring...' : 'Restore Backup'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmClearScope('jobs_and_queue')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#B45309] border border-[#B45309]/30 rounded-md hover:bg-[#F8F9FA]"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear Jobs &amp; Queue
            </button>
            <button
              type="button"
              onClick={() => setConfirmClearScope('factory_reset')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#B91C1C] border border-[#B91C1C]/30 rounded-md hover:bg-[#F8F9FA]"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Reset All Data
            </button>
          </div>
        </div>

        {confirmClearScope && (
          <div className="p-4 rounded-md border border-[#B91C1C]/30 bg-white flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-[#18181B]">
              {confirmClearScope === 'factory_reset'
                ? 'This will remove your saved CV, all jobs, portal connections, and seen history for this account.'
                : 'This will remove all saved jobs and empty your Apply Queue (your CV and connected portals stay intact).'}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={clearingWorkspace}
                onClick={() => setConfirmClearScope(null)}
                className="px-3 py-1.5 text-xs font-medium text-[#52525B] border border-[#E4E4E7] rounded-md"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={clearingWorkspace}
                onClick={() => void handleExecuteWorkspaceClear(confirmClearScope)}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-md disabled:opacity-45"
              >
                {clearingWorkspace ? 'Clearing...' : 'Confirm Clear'}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* CLEAN INLINE SIGN-IN MODAL FALLBACK (NO BROWSER AGENT TAB NEEDED!) */}
      {loginModalPortal && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60">
          <div className="w-full max-w-4xl bg-white border border-[#E4E4E7] rounded-lg overflow-hidden flex flex-col max-h-[92vh]">
            <div className="px-5 py-4 border-b border-[#E4E4E7] flex items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-[#18181B]">
                  Sign In to {loginModalPortal.name}
                </h3>
                <p className="text-xs text-[#52525B]">
                  Complete your 1-time sign-in below, then click Done — Save Connection. Your session stays strictly under {accountEmail}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void closeSignInModal()}
                aria-label="Close sign-in window"
                className="p-1.5 text-[#71717A] hover:text-[#18181B]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="relative bg-[#0B111C] flex-1 overflow-auto flex items-center justify-center p-3 min-h-[340px]">
              {loginLoading || !loginSession?.screenshotDataUrl ? (
                <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Opening {loginModalPortal.name}...
                </div>
              ) : (
                <img
                  src={loginSession.screenshotDataUrl}
                  alt={`Sign in to ${loginModalPortal.name}`}
                  onClick={(e) => void handleModalImageClick(e)}
                  className={`max-w-full max-h-[54vh] object-contain border border-[#263347] rounded cursor-pointer select-none ${
                    loginBusy ? 'opacity-65 pointer-events-none' : ''
                  }`}
                />
              )}
            </div>

            <div className="px-5 py-4 border-t border-[#E4E4E7] bg-white space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type={maskInput ? 'password' : 'text'}
                  value={loginInput}
                  onChange={(e) => setLoginInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleModalSendText(true);
                    }
                  }}
                  placeholder="Click an input box above, then type email, password, or OTP..."
                  className="flex-1 min-w-[220px] px-3 py-2 text-xs border border-[#E4E4E7] rounded-md"
                />
                <button
                  type="button"
                  onClick={() => setMaskInput((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs text-[#52525B] border border-[#E4E4E7] rounded-md"
                >
                  <Lock className="w-3.5 h-3.5" />
                  {maskInput ? 'Hidden' : 'Visible'}
                </button>
                <button
                  type="button"
                  disabled={loginBusy || !loginInput.trim()}
                  onClick={() => void handleModalSendText(false)}
                  className="px-3 py-2 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md disabled:opacity-45"
                >
                  Type
                </button>
                <button
                  type="button"
                  disabled={loginBusy || !loginInput.trim()}
                  onClick={() => void handleModalSendText(true)}
                  className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md disabled:opacity-45"
                >
                  <CornerDownLeft className="w-3.5 h-3.5" />
                  Type &amp; Enter
                </button>
              </div>

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={verifyingLogin}
                  onClick={() => void handleDoneSaveConnection()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#15803D] hover:bg-[#166534] rounded-md disabled:opacity-45"
                >
                  {verifyingLogin ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                  Done — Save Connection
                </button>
                <button
                  type="button"
                  onClick={() => void closeSignInModal()}
                  className="px-3 py-2 text-xs font-medium text-[#52525B] border border-[#E4E4E7] rounded-md"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
