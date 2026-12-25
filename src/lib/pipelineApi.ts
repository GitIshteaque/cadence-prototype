import type {
  CandidateProfile,
  DiscoveredJobLead,
  FitEvaluation,
  FollowUpRecord,
  InterviewPrep,
  JobApplication,
  ResearchSource,
  ReviewAudit,
  TailoredPackage,
  WorkMode,
} from '../types/cadence';

export interface StageResponse<T> {
  data: T;
  durationMs: number;
}

let activeAccountEmail = '';

export function setActiveAccountEmail(email: string) {
  activeAccountEmail = (email || '').trim().toLowerCase();
}

export function getActiveAccountEmail(): string {
  return activeAccountEmail;
}

function buildApiHeaders(extra?: Record<string, string>): Record<string, string> {
  return {
    ...(extra || {}),
    ...(activeAccountEmail ? { 'X-Account-Email': activeAccountEmail } : {}),
  };
}

const TRANSIENT_RETRY_STATUSES = new Set([502, 503, 504]);

async function fetchWithTransientRetry(
  url: string,
  init: RequestInit,
  maxRetries = 2
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const resp = await fetch(url, init);
      if (!TRANSIENT_RETRY_STATUSES.has(resp.status) || attempt === maxRetries) {
        return resp;
      }
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    } catch (err) {
      lastErr = err;
      if (attempt === maxRetries) throw err;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Network connection interrupted. Please retry.');
}

async function postStage<T>(endpoint: string, body: unknown): Promise<StageResponse<T>> {
  const response = await fetchWithTransientRetry(endpoint, {
    method: 'POST',
    headers: buildApiHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });

  const json = await response.json().catch(() => null);
  if (!response.ok || !json?.ok) {
    throw new Error(json?.error || `Request failed (${response.status}). Please retry.`);
  }
  return {
    data: json.data as T,
    durationMs: Number(json.durationMs) || 0,
  };
}

async function getStage<T>(endpoint: string): Promise<StageResponse<T>> {
  const response = await fetchWithTransientRetry(endpoint, {
    headers: buildApiHeaders(),
  });
  const json = await response.json().catch(() => null);
  if (!response.ok || !json?.ok) {
    throw new Error(json?.error || `Request failed (${response.status}). Please retry.`);
  }
  return {
    data: json.data as T,
    durationMs: Number(json.durationMs) || 0,
  };
}

export interface ParsedProfileResponse {
  fullName: string;
  headline: string;
  email: string;
  phone: string;
  location: string;
  portfolioUrl: string;
  linkedinUrl: string;
  summary: string;
  skills: string[];
  experiences: Array<{
    role: string;
    company: string;
    location: string;
    dates: string;
    bullets: string[];
  }>;
  projects: Array<{
    name: string;
    roleOrContext: string;
    dates: string;
    description: string;
    technologies: string[];
  }>;
  education: Array<{
    degree: string;
    institution: string;
    dates: string;
    details: string;
  }>;
  suggestedTargetRoles: string[];
}

export interface ParsedJobResponse {
  title: string;
  company: string;
  location: string;
  workMode: WorkMode;
  compensation: string;
  sourceUrl: string;
  description: string;
  requirements: string[];
  niceToHaves: string[];
  contactEmail?: string;
  contactPhone?: string;
  contactName?: string;
}

export interface FoundContactResponse {
  contactEmail: string;
  contactPhone: string;
  contactName: string;
  emailType?: 'hr_verified' | 'company_general' | 'external_hr' | 'none';
  companyWebsite?: string;
  companyAddress?: string;
  sourceNote: string;
}

export interface LlmCallRecord {
  id: string;
  timestamp: string;
  provider: 'freellmapi' | 'openrouter' | 'gemini';
  model: string;
  stage: string;
  ok: boolean;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  fallbackUsed?: boolean;
  error?: string;
}

export interface LlmUsageSnapshot {
  configured: boolean;
  activeProvider: 'freellmapi' | 'openrouter' | 'gemini';
  model: string;
  baseUrl: string | null;
  status: 'running' | 'healthy' | 'rate_limited' | 'error' | 'idle' | 'offline';
  inFlightRequests: number;
  totalCalls: number;
  succeededCalls: number;
  failedCalls: number;
  fallbackCalls: number;
  rateLimitedCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  lastLatencyMs: number;
  avgLatencyMs: number;
  lastCallAt: string;
  lastSuccessAt: string;
  lastErrorAt: string;
  lastErrorMessage: string;
  lastStage: string;
  lastModelUsed: string;
  recentCalls: LlmCallRecord[];
}

export type PrimaryLlmPreference = 'auto' | 'freellmapi' | 'openrouter' | 'gemini';

export interface LlmSettingsSummary {
  primaryProviderPreference: PrimaryLlmPreference;
  activeProvider: 'freellmapi' | 'openrouter' | 'gemini';
  freeLlmKeyConfigured: boolean;
  freeLlmKeyMasked: string;
  freeLlmBaseUrl: string;
  cloudflareTunnelUrl?: string;
  freeLlmModel: string;
  openRouterKeyConfigured: boolean;
  openRouterKeyMasked: string;
  openRouterModel: string;
  geminiKeyConfigured: boolean;
  geminiKeyMasked: string;
  geminiDisabled: boolean;
  usage: LlmUsageSnapshot;
  healthTest?: {
    ok: boolean;
    provider: string;
    model: string;
    latencyMs: number;
    message: string;
  };
}

export interface ModulesStatusResponse {
  provider: 'freellmapi' | 'openrouter' | 'gemini';
  groundingProvider: 'gemini' | 'none';
  model: string;
  geminiConfigured: boolean;
  geminiDisabled?: boolean;
  openRouterConfigured?: boolean;
  freeLlmConfigured: boolean;
  freeLlmModel: string | null;
  freeLlmBaseUrl?: string | null;
  googleMapsKeyConfigured?: boolean;
  llmUsage?: LlmUsageSnapshot;
  smtp: {
    configured: boolean;
    mode?: 'gmail' | 'smtp' | 'none';
    host: string | null;
    port: number | null;
    fromAddress: string | null;
  };
  scraper?: {
    cheerioEnabled: boolean;
    jsonLdEnabled: boolean;
    googleMapsEnabled: boolean;
    builtInFeeds: string[];
  };
  browserAgent?: {
    available: boolean;
    engine: string;
    persistentProfile?: boolean;
    activeSessions: number;
  };
}

export type PortalLoginKey = 'google' | 'linkedin' | 'naukri' | 'shine' | 'apna' | 'internshala';

export interface PortalSessionStatus {
  key: PortalLoginKey;
  name: string;
  loginUrl: string;
  connected: boolean;
  description: string;
  hasSavedCredentials?: boolean;
  savedIdentifierMasked?: string;
  hasSavedPassword?: boolean;
  syncedAccountName?: string;
  syncedAccountEmail?: string;
  syncedHeadline?: string;
  syncedAt?: string;
  cookieCount?: number;
  cookieExpiresAt?: string;
}

export interface AutoConnectPortalResult {
  portalKey: PortalLoginKey;
  connected: boolean;
  needsHumanVerification: boolean;
  message: string;
  portals: PortalSessionStatus[];
}

export interface AgentStepLog {
  id: string;
  step: number;
  timestamp: string;
  thought: string;
  actionType: string;
  actionDetail: string;
  status: 'done' | 'paused' | 'error';
}

export interface AgentMissingField {
  index: number;
  label: string;
  tag: string;
  type: string;
  required?: boolean;
  options?: string[];
  currentValue?: string;
}

export interface AgentSessionSnapshot {
  sessionId: string;
  mode: 'job_apply' | 'custom_task' | 'portal_login';
  status: 'idle' | 'running' | 'awaiting_permission' | 'awaiting_human' | 'completed' | 'error' | 'stopped';
  persistentProfile?: boolean;
  goal: string;
  jobId?: string;
  jobTitle?: string;
  company?: string;
  currentUrl: string;
  pageTitle: string;
  screenshotDataUrl: string;
  viewport: { width: number; height: number };
  stepCount: number;
  maxSteps: number;
  steps: AgentStepLog[];
  discoveredEmail: string;
  discoveredPhone: string;
  filledFields: Array<{ label: string; value: string }>;
  cvAttached: boolean;
  autoApproveSubmit: boolean;
  pendingAction: {
    type: 'submit_application' | 'login_required' | 'otp_or_captcha' | 'manual_review';
    message: string;
    targetElementText?: string;
    elementIndex?: number;
    missingFields?: AgentMissingField[];
  } | null;
  finalSummary: string;
  errorMessage: string;
  updatedAt: number;
}

export interface DiscoveryHistorySummary {
  totalTracked: number;
  appliedCount: number;
  queuedCount: number;
  seenCount: number;
  dismissedCount: number;
  updatedAt: string;
}

export type MasterEventType =
  | 'portal_applied'
  | 'email_sent'
  | 'waf_blocked'
  | 'signup_wall'
  | 'qualification_skipped'
  | 'suspicion_skipped'
  | 'user_skipped'
  | 'user_removed'
  | 'user_dismissed'
  | 'user_marked_done'
  | 'auto_removed'
  | 'flagged'
  | 'failed';

export type MasterRuleAction =
  | 'prefer_portal'
  | 'bypass_to_email'
  | 'auto_remove_dead_end'
  | 'ask_user';

export interface MasterLearnedRule {
  id: string;
  source: 'auto_learned' | 'user_taught' | 'default';
  action: MasterRuleAction;
  target: string;
  summary: string;
  confidence: number;
  hitCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface LearnedBrowserActionSummary {
  id: string;
  domain: string;
  urlPattern: string;
  tag: string;
  role: string;
  text: string;
  label: string;
  actionType: 'click' | 'type';
  hitCount: number;
  updatedAt: string;
}

export interface MasterRunReportJobItem {
  jobId: string;
  company: string;
  title: string;
  portal: string;
  outcome:
    | 'portal_and_email'
    | 'portal_only'
    | 'email_only'
    | 'qualification_skipped'
    | 'suspicion_skipped'
    | 'auto_removed'
    | 'flagged'
    | 'skipped'
    | 'failed';
  qualificationCheck: string;
  actionsTaken: string;
  emailTo?: string;
}

export interface MasterRunReport {
  id: string;
  startedAt: string;
  finishedAt: string;
  durationSec: number;
  totalProcessed: number;
  portalConfirmedCount: number;
  emailSentCount: number;
  qualificationSkippedCount: number;
  suspicionSkippedCount: number;
  autoRemovedCount: number;
  flaggedCount?: number;
  skippedCount: number;
  failedCount: number;
  summaryHeadline: string;
  items: MasterRunReportJobItem[];
}

export interface QualificationCheckResponse {
  qualified: boolean;
  candidateYears: number;
  requiredMinYears: number;
  reason: string;
  shortLabel: string;
}

export interface MasterAgentEventRecord {
  id: string;
  timestamp: string;
  eventType: MasterEventType;
  company: string;
  title: string;
  domain: string;
  portal: string;
  detail: string;
  learnedAction?: string;
}

export interface MasterAgentSettings {
  autopilotEnabled: boolean;
  autoBypassSignupWalls: boolean;
  autoRemoveDeadEnds: boolean;
  enforceQualificationCheck: boolean;
  skipSuspiciousJobs: boolean;
}

export interface MasterAgentMemoryResponse {
  version: number;
  updatedAt: string;
  settings: MasterAgentSettings;
  learnedRules: MasterLearnedRule[];
  learnedBrowserActions?: LearnedBrowserActionSummary[];
  recentEvents: MasterAgentEventRecord[];
  lastRunReport?: MasterRunReport | null;
  runHistory?: MasterRunReport[];
  stats: {
    totalDecisions: number;
    autoBypassedCount: number;
    autoRemovedCount: number;
    portalAppliedCount: number;
    emailSentCount: number;
    qualificationSkippedCount?: number;
    suspicionSkippedCount?: number;
  };
  activeLlmProvider?: string;
  activeLlmModel?: string;
  geminiDisabled?: boolean;
}

export interface MasterDecisionResponse {
  decision: 'portal_and_email' | 'email_only_bypass' | 'auto_remove';
  reason: string;
  matchedRuleId?: string;
  domain: string;
  portalName: string;
  confidence: number;
}

export type BackendLogCategory =
  | 'portal_apply'
  | 'email_dispatch'
  | 'qualification'
  | 'safety_skip'
  | 'master_agent'
  | 'browser_error'
  | 'system';

export type BackendLogLevel = 'info' | 'success' | 'warning' | 'error';

export interface BackendLogEntry {
  id: string;
  timestamp: string;
  runId?: string;
  category: BackendLogCategory;
  level: BackendLogLevel;
  company: string;
  title: string;
  portal: string;
  url?: string;
  portalStatus: 'applied' | 'bypassed' | 'skipped' | 'failed' | 'none';
  emailStatus: 'sent' | 'failed' | 'not_found' | 'skipped' | 'none';
  emailFrom?: string;
  emailTo?: string;
  emailMessageId?: string;
  summary: string;
  backendDetail: string;
}

export interface BackendLogsResponse {
  logs: BackendLogEntry[];
  counts: {
    total: number;
    success: number;
    warning: number;
    error: number;
    emailsSent: number;
    portalsApplied: number;
  };
}

export const pipelineApi = {
  async getModulesStatus(): Promise<ModulesStatusResponse> {
    const response = await fetch('/api/pipeline/modules', { headers: buildApiHeaders() });
    if (!response.ok) {
      throw new Error('Could not load server integration status.');
    }
    return response.json();
  },

  getLlmUsage() {
    return getStage<LlmUsageSnapshot>('/api/llm/usage');
  },

  pingLlm() {
    return postStage<LlmUsageSnapshot>('/api/llm/ping', {});
  },

  getLlmSettings() {
    return getStage<LlmSettingsSummary>('/api/settings/llm');
  },

  saveLlmSettings(params: {
    primaryProviderPreference?: PrimaryLlmPreference;
    freeLlmApiKey?: string;
    freeLlmBaseUrl?: string;
    cloudflareTunnelUrl?: string;
    freeLlmModel?: string;
    openRouterApiKey?: string;
    openRouterModel?: string;
    geminiApiKey?: string;
    disableGeminiFallback?: boolean;
    runHealthTest?: boolean;
  }) {
    return postStage<LlmSettingsSummary>('/api/settings/llm', params);
  },

  parseProfile(rawCvText: string) {
    return postStage<ParsedProfileResponse>('/api/pipeline/profile-parse', { rawCvText });
  },

  discoverJobs(params: {
    roleQuery: string;
    location: string;
    workMode: string;
    keywords: string;
    portalUrls?: string[];
    profile?: CandidateProfile | null;
    sourceMode?: 'all' | 'kolkata_only' | 'google_maps';
    includeRemoteInternational?: boolean;
    page?: number;
    excludeKeys?: string[];
    freshOnly?: boolean;
    allowedPortals?: PortalLoginKey[];
    strictConnectedOnly?: boolean;
  }) {
    return postStage<{
      leads: DiscoveredJobLead[];
      sources: ResearchSource[];
      pageUsed?: number;
      excludedCount?: number;
      historyExcludedCount?: number;
      portalBreakdown?: Record<string, number>;
      connectedPortalsUsed?: PortalLoginKey[];
      skippedDisconnectedPortals?: PortalLoginKey[];
      searchedAlternativeRoles?: string[];
    }>('/api/pipeline/discover', params);
  },

  getDiscoveryHistory() {
    return getStage<DiscoveryHistorySummary>('/api/discovery/history');
  },

  recordDiscoveryHistory(
    items: Array<{ company: string; title: string; sourceUrl?: string; sourcePortal?: string }>,
    status: 'seen' | 'queued' | 'applied' | 'dismissed'
  ) {
    return postStage<{ recorded: number; totalTracked: number }>('/api/discovery/history/record', {
      items,
      status,
    });
  },

  clearDiscoveryHistory(keepApplied = true) {
    return postStage<{ removedCount: number; remainingCount: number }>('/api/discovery/history/clear', {
      keepApplied,
    });
  },

  ingestUrl(url: string) {
    return postStage<ParsedJobResponse>('/api/pipeline/ingest-url', { url });
  },

  parseText(rawText: string, sourceUrl?: string) {
    return postStage<ParsedJobResponse>('/api/pipeline/parse-text', { rawText, sourceUrl });
  },

  findContact(params: {
    company: string;
    title?: string;
    sourceUrl?: string;
    description?: string;
    location?: string;
  }) {
    return postStage<FoundContactResponse>('/api/pipeline/find-contact', params);
  },

  evaluateFit(profile: CandidateProfile, job: JobApplication) {
    return postStage<FitEvaluation>('/api/pipeline/evaluate', { profile, job });
  },

  draftPackage(profile: CandidateProfile, job: JobApplication, evaluation?: FitEvaluation | null) {
    return postStage<TailoredPackage>('/api/pipeline/draft', { profile, job, evaluation });
  },

  reviewPackage(profile: CandidateProfile, job: JobApplication, tailoredPackage: TailoredPackage) {
    return postStage<ReviewAudit>('/api/pipeline/review', { profile, job, tailoredPackage });
  },

  revisePackage(
    profile: CandidateProfile,
    job: JobApplication,
    tailoredPackage: TailoredPackage,
    reviewAudit: ReviewAudit,
    extraInstructions?: string
  ) {
    return postStage<TailoredPackage>('/api/pipeline/revise', {
      profile,
      job,
      tailoredPackage,
      reviewAudit,
      extraInstructions,
    });
  },

  generateInterviewPrep(
    profile: CandidateProfile,
    job: JobApplication,
    tailoredPackage?: TailoredPackage | null,
    reviewAudit?: ReviewAudit | null
  ) {
    return postStage<InterviewPrep>('/api/pipeline/interview-prep', {
      profile,
      job,
      tailoredPackage,
      reviewAudit,
    });
  },

  async downloadPdf(params: {
    tailoredPackage: TailoredPackage;
    kind: 'cv' | 'coverLetter' | 'both';
    jobTitle: string;
    company: string;
  }): Promise<string> {
    const response = await fetch('/api/pipeline/export-pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });

    if (!response.ok) {
      const errJson = await response.json().catch(() => null);
      throw new Error(errJson?.error || `PDF export failed (${response.status}).`);
    }

    const blob = await response.blob();
    const disposition = response.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="([^"]+)"/);
    const filename = match?.[1] || `Application_${params.kind}.pdf`;

    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
    return filename;
  },

  async downloadApplicationsExcel(params: {
    jobs: JobApplication[];
    followUpRecords?: Record<string, FollowUpRecord>;
    candidateName?: string;
  }): Promise<string> {
    const response = await fetch('/api/pipeline/export-excel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });

    if (!response.ok) {
      const errJson = await response.json().catch(() => null);
      throw new Error(errJson?.error || `Excel export failed (${response.status}).`);
    }

    const blob = await response.blob();
    const disposition = response.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="([^"]+)"/);
    const filename = match?.[1] || `Applications_Tracker_${new Date().toISOString().slice(0, 10)}.xlsx`;

    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
    return filename;
  },

  testSmtp() {
    return postStage<{ ok: boolean; host: string; fromAddress: string }>('/api/pipeline/test-smtp', {});
  },

  sendEmail(params: {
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
    return postStage<{ sent: boolean; messageId: string; from?: string; to: string; attachments: string[] }>(
      '/api/pipeline/send-email',
      params
    );
  },

  sendFollowUpEmail(params: {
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
    return postStage<{ sent: boolean; messageId: string; from?: string; to: string; attachments: string[] }>(
      '/api/pipeline/send-follow-up',
      params
    );
  },

  async getAgentPortals(): Promise<PortalSessionStatus[]> {
    const response = await fetch('/api/agent/portals', { headers: buildApiHeaders() });
    const json = await response.json().catch(() => null);
    if (!response.ok || !json?.ok) {
      throw new Error(json?.error || 'Could not load portal connection status.');
    }
    return json.data as PortalSessionStatus[];
  },

  saveAndVerifyAgentPortals(portalKey?: PortalLoginKey, accountEmail?: string) {
    return postStage<PortalSessionStatus[]>('/api/agent/portals/save', {
      portalKey,
      accountEmail: accountEmail || activeAccountEmail || undefined,
    });
  },

  autoConnectAgentPortal(params: {
    portalKey: PortalLoginKey;
    identifier?: string;
    password?: string;
    accountEmail?: string;
  }) {
    return postStage<AutoConnectPortalResult>('/api/agent/portals/auto-login', {
      ...params,
      accountEmail: params.accountEmail || activeAccountEmail || undefined,
    });
  },

  saveAgentCredentials(params: {
    portalKey: PortalLoginKey;
    identifier: string;
    password?: string;
  }) {
    return postStage<{
      summary: { hasSavedCredentials: boolean; savedIdentifierMasked: string; hasSavedPassword: boolean };
      portals: PortalSessionStatus[];
    }>('/api/agent/credentials', params);
  },

  async deleteAgentCredentials(portalKey: PortalLoginKey): Promise<void> {
    await fetch(`/api/agent/credentials/${encodeURIComponent(portalKey)}`, {
      method: 'DELETE',
      headers: buildApiHeaders(),
    }).catch(() => undefined);
  },

  clearAllAgentCredentials() {
    return postStage<{ cleared: boolean }>('/api/agent/credentials/clear', {});
  },

  clearAgentPortalCookies(portalKey?: PortalLoginKey) {
    return postStage<{ cleared: boolean }>('/api/agent/portals/clear', { portalKey });
  },

  issueSyncToken(accountEmail?: string) {
    return postStage<{ token: string; expiresAt: number }>('/api/agent/sync-token', {
      accountEmail: accountEmail || activeAccountEmail || undefined,
    });
  },

  importAgentPortalCookies(params: {
    cookies?: Array<Record<string, unknown>>;
    cookieHeader?: string;
    portalKey?: PortalLoginKey;
    accountEmail?: string;
    userAgent?: string;
  }) {
    return postStage<{
      importedCount: number;
      importedOrigins: number;
      connectedKeys: PortalLoginKey[];
      portals: PortalSessionStatus[];
    }>('/api/agent/portals/import-cookies', {
      ...params,
      accountEmail: params.accountEmail || activeAccountEmail || undefined,
    });
  },

  getExtensionDownloadUrl(accountEmail?: string): string {
    const email = accountEmail || activeAccountEmail;
    const q = email ? `?email=${encodeURIComponent(email)}` : '';
    return `/api/agent/extension.zip${q}`;
  },

  async downloadChromeExtension(accountEmail?: string): Promise<string> {
    const email = accountEmail || activeAccountEmail || undefined;
    const response = await fetch('/api/agent/extension-bundle', {
      method: 'POST',
      headers: buildApiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        accountEmail: email,
        appOrigin: typeof window !== 'undefined' ? window.location.origin : undefined,
      }),
    });

    const json = (await response.json().catch(() => null)) as
      | {
          ok?: boolean;
          error?: string;
          data?: { filename?: string; mimeType?: string; byteLength?: number; base64?: string };
        }
      | null;

    if (!response.ok || !json?.ok || !json.data?.base64) {
      throw new Error(json?.error || `Could not download Chrome Sync extension (${response.status}).`);
    }

    const raw = window.atob(json.data.base64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      bytes[i] = raw.charCodeAt(i);
    }

    // Verify ZIP local file header signature (PK\x03\x04) and exact byte length
    if (
      bytes.length < 22 ||
      bytes[0] !== 0x50 ||
      bytes[1] !== 0x4b ||
      bytes[2] !== 0x03 ||
      bytes[3] !== 0x04 ||
      (typeof json.data.byteLength === 'number' && bytes.length !== json.data.byteLength)
    ) {
      throw new Error('The extension archive failed integrity verification. Please try downloading again.');
    }

    const filename = json.data.filename || 'ai-chrome-sync-v2.zip';
    const blob = new Blob([bytes], { type: 'application/zip' });
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 3000);
    return filename;
  },

  forceStopAgent(sessionId?: string) {
    return postStage<{ killedCount: number }>('/api/agent/force-stop', { sessionId });
  },

  startAgentSession(params: {
    url: string;
    goal?: string;
    mode?: 'job_apply' | 'custom_task' | 'portal_login';
    job?: Partial<JobApplication>;
    profile?: Partial<CandidateProfile>;
    tailoredPackage?: TailoredPackage | null;
    accountEmail?: string;
    autoApproveSubmit?: boolean;
    handsFreeAutoAdvance?: boolean;
  }) {
    return postStage<AgentSessionSnapshot>('/api/agent/session/start', {
      ...params,
      accountEmail: params.accountEmail || activeAccountEmail || undefined,
    });
  },

  async getAgentSession(sessionId: string): Promise<AgentSessionSnapshot> {
    const response = await fetchWithTransientRetry(
      `/api/agent/session/${encodeURIComponent(sessionId)}`,
      { headers: buildApiHeaders() },
      2
    );
    const json = await response.json().catch(() => null);
    if (!response.ok || !json?.ok) {
      throw new Error(json?.error || `Could not refresh background application status (${response.status}).`);
    }
    return json.data as AgentSessionSnapshot;
  },

  interactAgentSession(
    sessionId: string,
    action:
      | { type: 'click'; x: number; y: number }
      | { type: 'type'; text: string; pressEnter?: boolean; sensitive?: boolean }
      | { type: 'key'; key: string }
      | { type: 'scroll'; direction: 'up' | 'down' }
      | { type: 'back' }
      | { type: 'navigate'; url: string }
      | { type: 'upload_cv' }
  ) {
    return postStage<AgentSessionSnapshot>(
      `/api/agent/session/${encodeURIComponent(sessionId)}/interact`,
      { action }
    );
  },

  approveAgentSession(sessionId: string) {
    return postStage<AgentSessionSnapshot>(
      `/api/agent/session/${encodeURIComponent(sessionId)}/approve`,
      {}
    );
  },

  resumeAgentSession(
    sessionId: string,
    extraInstruction?: string,
    answers?: Array<{ elementIndex: number; value: string; label?: string }>
  ) {
    return postStage<AgentSessionSnapshot>(
      `/api/agent/session/${encodeURIComponent(sessionId)}/resume`,
      { extraInstruction, answers }
    );
  },

  stopAgentSession(sessionId: string) {
    return postStage<AgentSessionSnapshot>(
      `/api/agent/session/${encodeURIComponent(sessionId)}/stop`,
      {}
    );
  },

  async closeAgentSession(sessionId: string): Promise<void> {
    await fetch(`/api/agent/session/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }).catch(() => undefined);
  },

  getMasterAgentMemory() {
    return getStage<MasterAgentMemoryResponse>('/api/master-agent/memory');
  },

  recordMasterEvent(params: {
    eventType: MasterEventType;
    company?: string;
    title?: string;
    url?: string;
    portal?: string;
    detail?: string;
  }) {
    return postStage<{ memory: MasterAgentMemoryResponse; learnedRule?: MasterLearnedRule }>(
      '/api/master-agent/event',
      params
    );
  },

  decideMasterJob(params: {
    url?: string;
    company?: string;
    title?: string;
    sourcePortal?: string;
    hasContactEmail?: boolean;
    connectedPortals?: string[];
  }) {
    return postStage<MasterDecisionResponse>('/api/master-agent/decide', params);
  },

  teachMasterAgent(instruction: string) {
    return postStage<{ memory: MasterAgentMemoryResponse; rule: MasterLearnedRule; parsedBy: string }>(
      '/api/master-agent/teach',
      { instruction }
    );
  },

  updateMasterSettings(patch: Partial<MasterAgentSettings>) {
    return postStage<MasterAgentMemoryResponse>('/api/master-agent/settings', patch);
  },

  async deleteMasterRule(ruleId: string): Promise<MasterAgentMemoryResponse> {
    const response = await fetch(`/api/master-agent/rules/${encodeURIComponent(ruleId)}`, {
      method: 'DELETE',
      headers: buildApiHeaders(),
    });
    const json = await response.json().catch(() => null);
    if (!response.ok || !json?.ok) {
      throw new Error(json?.error || 'Could not remove learned rule.');
    }
    return json.data as MasterAgentMemoryResponse;
  },

  checkJobQualification(params: {
    profile: CandidateProfile;
    jobTitle: string;
    jobDescription: string;
    requirements?: string[];
  }) {
    return postStage<QualificationCheckResponse>('/api/master-agent/qualification-check', params);
  },

  saveMasterRunReport(report: Omit<MasterRunReport, 'id'>) {
    return postStage<MasterAgentMemoryResponse>('/api/master-agent/run-report', report);
  },

  resetMasterMemory() {
    return postStage<MasterAgentMemoryResponse>('/api/master-agent/reset', {});
  },

  getBackendLogs(options?: { limit?: number; level?: string; category?: string }) {
    const q = new URLSearchParams();
    if (options?.limit) q.set('limit', String(options.limit));
    if (options?.level && options.level !== 'all') q.set('level', options.level);
    if (options?.category && options.category !== 'all') q.set('category', options.category);
    const suffix = q.toString() ? `?${q.toString()}` : '';
    return getStage<BackendLogsResponse>(`/api/logs${suffix}`);
  },

  appendBackendLog(entry: Omit<BackendLogEntry, 'id' | 'timestamp'> & { timestamp?: string }) {
    return postStage<BackendLogEntry>('/api/logs', entry);
  },

  async clearBackendLogs() {
    const response = await fetch('/api/logs', {
      method: 'DELETE',
      headers: buildApiHeaders(),
    });
    const json = await response.json().catch(() => null);
    if (!response.ok || !json?.ok) {
      throw new Error(json?.error || 'Could not clear server logs.');
    }
    return json.data as { cleared: number };
  },

  async downloadBackendLogs(format: 'txt' | 'csv' | 'json' = 'txt'): Promise<string> {
    const response = await fetch(`/api/logs/download?format=${encodeURIComponent(format)}`, {
      headers: buildApiHeaders(),
    });
    if (!response.ok) {
      throw new Error(`Could not download logs (${response.status}).`);
    }
    const blob = await response.blob();
    const disposition = response.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="([^"]+)"/);
    const filename = match?.[1] || `ai-career-logs-${new Date().toISOString().slice(0, 10)}.${format}`;

    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
    return filename;
  },
};
