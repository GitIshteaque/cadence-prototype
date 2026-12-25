import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import {
  assertSafePublicUrl,
  callFreeLlmChat,
  callOpenRouterChat,
  classifyAndRankCompanyEmails,
  extractContactsFromHtmlOrText,
  extractJsonObjectString,
  generateGeminiWithFallback,
  getActiveProviderInfo,
  getFreeLlmConfig,
  hasGeminiKey,
  isGeminiDisabled,
  PipelineError,
} from './geminiClient.ts';
import {
  computeCandidateExperienceYears,
  evaluateCandidateQualification,
  getLearnedBrowserActionsForDomain,
  getMasterAgentMemory,
  recordLearnedBrowserAction,
  type LearnedBrowserAction,
} from './masterAgentService.ts';
import { appendBackendLog } from './logService.ts';
import { generatePackagePdfBuffer, sanitizePdfFilename } from './pdfGenerator.ts';
import {
  clearAllPortalCredentials,
  deletePortalCredential,
  getPortalCredentialRaw,
  getPortalCredentialSummary,
  savePortalCredential,
} from './portalVaultService.ts';
import {
  getUserNamespaceHash,
  normalizeAccountEmail,
  resolveUserSubPath,
} from './userIsolation.ts';
import type { CandidateProfile, JobApplication, TailoredPackage } from '../src/types/cadence.ts';

export type AgentSessionMode = 'job_apply' | 'custom_task' | 'portal_login';
export type AgentSessionStatus =
  | 'idle'
  | 'running'
  | 'awaiting_permission'
  | 'awaiting_human'
  | 'completed'
  | 'error'
  | 'stopped';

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

export interface AgentPendingAction {
  type: 'submit_application' | 'login_required' | 'otp_or_captcha' | 'manual_review';
  message: string;
  targetElementText?: string;
  elementIndex?: number;
  missingFields?: AgentMissingField[];
}

export interface AgentSessionSnapshot {
  sessionId: string;
  mode: AgentSessionMode;
  status: AgentSessionStatus;
  persistentProfile: boolean;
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
  pendingAction: AgentPendingAction | null;
  finalSummary: string;
  errorMessage: string;
  updatedAt: number;
}

export type PortalLoginKey = 'google' | 'linkedin' | 'naukri' | 'shine' | 'apna' | 'internshala';

export interface PortalSessionStatus {
  key: PortalLoginKey;
  name: string;
  loginUrl: string;
  connected: boolean;
  description: string;
  hasSavedCredentials: boolean;
  savedIdentifierMasked: string;
  hasSavedPassword: boolean;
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
  liveSessionId?: string;
}

interface DomInteractiveElement {
  index: number;
  tag: string;
  type: string;
  role: string;
  text: string;
  label: string;
  placeholder: string;
  name: string;
  href: string;
  value: string;
  required: boolean;
  checked?: boolean;
  inModal?: boolean;
  inNavOrFooter?: boolean;
  options?: string[];
  coords?: { cx: number; cy: number; w: number; h: number };
}

interface SinglePlannedAction {
  action: 'click' | 'click_coordinates' | 'type' | 'select' | 'check' | 'upload_cv' | 'scroll' | 'wait' | 'navigate';
  elementIndex?: number;
  x?: number;
  y?: number;
  value?: string;
  url?: string;
  direction?: 'down' | 'up';
}

interface PlannedBrowserAction {
  thought: string;
  action:
    | 'click'
    | 'click_coordinates'
    | 'type'
    | 'select'
    | 'check'
    | 'upload_cv'
    | 'scroll'
    | 'wait'
    | 'navigate'
    | 'batch_actions'
    | 'request_permission_submit'
    | 'request_human_intervention'
    | 'done';
  elementIndex?: number;
  x?: number;
  y?: number;
  value?: string;
  url?: string;
  direction?: 'down' | 'up';
  actions?: SinglePlannedAction[];
  summary?: string;
  reason?: string;
  interventionType?: 'login_required' | 'otp_or_captcha' | 'manual_review';
  missingFields?: AgentMissingField[];
}

interface InternalAgentSession {
  sessionId: string;
  mode: AgentSessionMode;
  status: AgentSessionStatus;
  goal: string;
  job?: Partial<JobApplication>;
  profile?: Partial<CandidateProfile>;
  tailoredPackage?: TailoredPackage | null;
  accountEmail?: string;
  autoApproveSubmit: boolean;
  handsFreeAutoAdvance: boolean;
  page: Page;
  tempDir: string;
  cvFilePath: string | null;
  currentUrl: string;
  pageTitle: string;
  screenshotDataUrl: string;
  stepCount: number;
  maxSteps: number;
  steps: AgentStepLog[];
  discoveredEmail: string;
  discoveredPhone: string;
  filledFields: Array<{ label: string; value: string }>;
  cvAttached: boolean;
  pendingAction: AgentPendingAction | null;
  finalSummary: string;
  errorMessage: string;
  stopRequested: boolean;
  forceAborted: boolean;
  loopActive: boolean;
  extraInstruction: string;
  autoLoginAttemptedPortals: Set<string>;
  clickedElementSignatures: Set<string>;
  qualificationChecked: boolean;
  llmParseMissCount: number;
  createdAt: number;
  updatedAt: number;
}

const VIEWPORT = { width: 1280, height: 760 };
const SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_ACTIVE_SESSIONS = 2;

// Per-user isolated non-incognito Chrome profiles stored strictly under .cadence-user-data/<userHash>
function getUserProfileDir(accountEmail?: string): string {
  const dir = resolveUserSubPath(accountEmail, 'browser-profile');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getUserStorageStateFile(accountEmail?: string): string {
  return resolveUserSubPath(accountEmail, 'storage-state.json');
}

function getUserPortalProfilesFile(accountEmail?: string): string {
  return resolveUserSubPath(accountEmail, 'portal-profiles.json');
}

function getUserBrowserMetaFile(accountEmail?: string): string {
  return resolveUserSubPath(accountEmail, 'browser-meta.json');
}

const DEFAULT_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface SyncedBrowserMeta {
  userAgent?: string;
  updatedAt?: string;
}

function readSyncedBrowserMeta(accountEmail?: string): SyncedBrowserMeta {
  try {
    const file = getUserBrowserMetaFile(accountEmail);
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as SyncedBrowserMeta) : {};
  } catch {
    return {};
  }
}

function saveSyncedBrowserMeta(accountEmail: string | undefined, meta: SyncedBrowserMeta): void {
  try {
    const file = getUserBrowserMetaFile(accountEmail);
    const prev = readSyncedBrowserMeta(accountEmail);
    const next: SyncedBrowserMeta = {
      userAgent: (meta.userAgent || prev.userAgent || '').trim().slice(0, 320) || undefined,
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(file, JSON.stringify(next), { mode: 0o600 });
  } catch {
    // non-fatal
  }
}

interface SyncedPortalProfile {
  accountName?: string;
  accountEmail?: string;
  headline?: string;
  syncedAt: string;
}

const PORTAL_DASHBOARD_URLS: Record<PortalLoginKey, string> = {
  google: 'https://myaccount.google.com/',
  linkedin: 'https://www.linkedin.com/feed/',
  naukri: 'https://www.naukri.com/mnjuser/homepage',
  shine: 'https://www.shine.com/myshine/mydashboard/',
  apna: 'https://apna.co/',
  internshala: 'https://internshala.com/student/dashboard',
};

function readSyncedPortalProfiles(accountEmail?: string): Partial<Record<PortalLoginKey, SyncedPortalProfile>> {
  try {
    const file = getUserPortalProfilesFile(accountEmail);
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      return parsed as Partial<Record<PortalLoginKey, SyncedPortalProfile>>;
    }
    return {};
  } catch {
    return {};
  }
}

function saveSyncedPortalProfile(
  portalKey: PortalLoginKey,
  data: SyncedPortalProfile,
  accountEmail?: string
): void {
  try {
    const file = getUserPortalProfilesFile(accountEmail);
    const all = readSyncedPortalProfiles(accountEmail);
    all[portalKey] = {
      accountName: data.accountName?.slice(0, 100) || undefined,
      accountEmail: data.accountEmail?.slice(0, 160) || undefined,
      headline: data.headline?.slice(0, 160) || undefined,
      syncedAt: data.syncedAt || new Date().toISOString(),
    };
    fs.writeFileSync(file, JSON.stringify(all), { mode: 0o600 });
  } catch {
    // non-fatal
  }
}

function clearSyncedPortalProfiles(portalKey?: PortalLoginKey, accountEmail?: string): void {
  try {
    const file = getUserPortalProfilesFile(accountEmail);
    if (!portalKey) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
      return;
    }
    const all = readSyncedPortalProfiles(accountEmail);
    delete all[portalKey];
    fs.writeFileSync(file, JSON.stringify(all), { mode: 0o600 });
  } catch {
    // non-fatal
  }
}

/**
 * Exposes the active user's synced cookies & Chrome User-Agent for server-side scrapers (e.g., Naukri.com).
 * Never exposes cookies to client responses.
 */
export function getSyncedPortalCookiesForScraper(
  portalKey: PortalLoginKey,
  accountEmail?: string
): { cookieHeader: string; userAgent: string } {
  const portal = PORTAL_LOGIN_CATALOG.find((p) => p.key === portalKey);
  const meta = readSyncedBrowserMeta(accountEmail);
  const userAgent = meta.userAgent || DEFAULT_CHROME_UA;
  if (!portal) return { cookieHeader: '', userAgent };

  const saved = readSavedStorageState(accountEmail);
  if (!saved?.cookies?.length) return { cookieHeader: '', userAgent };

  const matching = saved.cookies.filter((c) => {
    const dom = (c.domain || '').toLowerCase().replace(/^\./, '');
    return dom === portal.domainMatch || dom.endsWith(`.${portal.domainMatch}`);
  });
  const cookieHeader = matching.map((c) => `${c.name}=${c.value}`).join('; ');
  return { cookieHeader, userAgent };
}

/**
 * Rewrites regional/mobile portal subdomains (e.g. in.linkedin.com, m.linkedin.com)
 * to the canonical host (www.linkedin.com) where primary auth cookies like `li_at` live.
 */
function normalizePortalJobUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'linkedin.com' ||
      /^[a-z]{2}\.linkedin\.com$/.test(host) ||
      host === 'm.linkedin.com'
    ) {
      parsed.hostname = 'www.linkedin.com';
      parsed.searchParams.delete('originalSubdomain');
      parsed.searchParams.delete('trk');
      return parsed.toString();
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

type StoredCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None';
};

const LINKEDIN_SHARED_AUTH_COOKIES = new Set([
  'li_at',
  'li_rm',
  'jsessionid',
  'bcookie',
  'bscookie',
  'liap',
  'lidc',
]);

function isCookieNotExpired(expires: number | undefined, nowSec: number): boolean {
  if (typeof expires !== 'number' || !Number.isFinite(expires) || expires <= 0) return true;
  return expires > nowSec + 30;
}

/**
 * Mirrors `.www.linkedin.com` auth cookies onto `.linkedin.com` (if not already present)
 * so any regional subdomain redirect (e.g. in.linkedin.com) remains authenticated.
 */
function expandPortalAuthCookies(cookies: StoredCookie[]): StoredCookie[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const byKey = new Map<string, StoredCookie>();
  for (const c of cookies) {
    if (!c?.name || !c?.domain || !isCookieNotExpired(c.expires, nowSec)) continue;
    const key = `${c.domain.toLowerCase()}|${c.path || '/'}|${c.name}`;
    byKey.set(key, c);
  }

  const extras: StoredCookie[] = [];
  for (const c of byKey.values()) {
    const domLower = c.domain.toLowerCase();
    if (
      (domLower === '.www.linkedin.com' || domLower === 'www.linkedin.com') &&
      LINKEDIN_SHARED_AUTH_COOKIES.has(c.name.toLowerCase())
    ) {
      const rootKey = `.linkedin.com|${c.path || '/'}|${c.name}`;
      if (!byKey.has(rootKey)) {
        extras.push({
          ...c,
          domain: '.linkedin.com',
        });
      }
    }
  }

  for (const ex of extras) {
    byKey.set(`${ex.domain.toLowerCase()}|${ex.path || '/'}|${ex.name}`, ex);
  }
  return Array.from(byKey.values());
}

function deriveSecChUaHeader(userAgent: string): string {
  const match = userAgent.match(/Chrome\/(\d+)/i);
  const major = match?.[1] || '131';
  return `"Google Chrome";v="${major}", "Chromium";v="${major}", "Not_A Brand";v="24"`;
}

function isDisallowedJobSearchRedirect(targetUrl: string): boolean {
  try {
    const parsed = new URL(targetUrl);
    const host = parsed.hostname.toLowerCase();
    const full = `${host}${parsed.pathname}${parsed.search}`.toLowerCase();

    // Never leave a direct job portal to use a general search engine
    if (
      (/(^|\.)(google|bing|duckduckgo|yahoo)\./.test(host) && /\/search\b|[?&]q=/.test(full)) ||
      host === 'www.google.com' && parsed.pathname === '/'
    ) {
      return true;
    }
    // Never browse generic job search listing pages while in job_apply mode
    if (
      /linkedin\.com\/jobs\/search/i.test(full) ||
      /naukri\.com\/[^/]*-jobs(?:-in-|$|\?)/i.test(full) ||
      /shine\.com\/job-search/i.test(full) ||
      /internshala\.com\/(?:jobs|internships)\/?(?:\?|$)/i.test(full)
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

// Heavy ad/tracker hosts blocked to make portal loads 3-4x faster
const BLOCKED_TRACKER_HOSTS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'googletagmanager.com',
  'google-analytics.com',
  'facebook.net',
  'connect.facebook.net',
  'hotjar.com',
  'clarity.ms',
  'taboola.com',
  'outbrain.com',
  'criteo.com',
  'adnxs.com',
  'scorecardresearch.com',
  'quantserve.com',
  'adsrvr.org',
  'pubmatic.com',
  'rubiconproject.com',
];

export const PORTAL_LOGIN_CATALOG: Array<{
  key: PortalLoginKey;
  name: string;
  loginUrl: string;
  domainMatch: string;
  authCookieNames: string[];
  localStorageHints: string[];
  description: string;
}> = [
  {
    key: 'google',
    name: 'Google / Gmail Account',
    loginUrl: 'https://accounts.google.com/',
    domainMatch: 'google.com',
    authCookieNames: ['SID', 'SAPISID', 'HSID', '__Secure-1PSID', '__Secure-3PSID'],
    localStorageHints: [],
    description: 'Enables 1-click "Continue with Google" SSO across LinkedIn, Shine, Apna, Internshala & career portals.',
  },
  {
    key: 'linkedin',
    name: 'LinkedIn',
    loginUrl: 'https://www.linkedin.com/login',
    domainMatch: 'linkedin.com',
    authCookieNames: ['li_at'],
    localStorageHints: ['li_at', 'voyager'],
    description: 'Persistent LinkedIn session for Easy Apply and direct job postings.',
  },
  {
    key: 'naukri',
    name: 'Naukri.com',
    loginUrl: 'https://www.naukri.com/nlogin/login',
    domainMatch: 'naukri.com',
    authCookieNames: ['nauk_at', 'MYNAUKRI', 'NKPARAM', 'NK_SSID', '_t_ds', 'info'],
    localStorageHints: ['nauk_at', 'user', 'token', 'auth', 'mynaukri'],
    description: 'Persistent Naukri.com candidate login for 1-click India recruiter applications.',
  },
  {
    key: 'shine',
    name: 'Shine.com',
    loginUrl: 'https://www.shine.com/myshine/login/',
    domainMatch: 'shine.com',
    authCookieNames: ['sessionid', 'shine_auth', 'token', 'user_id', 'is_logged_in'],
    localStorageHints: ['token', 'auth', 'user', 'candidate', 'shine'],
    description: 'Persistent Shine.com session for Kolkata & India recruiter postings.',
  },
  {
    key: 'apna',
    name: 'Apna.co',
    loginUrl: 'https://apna.co/',
    domainMatch: 'apna.co',
    authCookieNames: ['access_token', 'auth_token', 'apna_token', 'token', 'session', 'refresh_token', 'user_id'],
    localStorageHints: ['token', 'access', 'auth', 'refresh', 'user', 'candidate', 'jwt', 'apna', 'logged', 'phone'],
    description: 'Persistent Apna.co session (cookies + localStorage) for direct apply, walk-ins & questionnaires.',
  },
  {
    key: 'internshala',
    name: 'Internshala',
    loginUrl: 'https://internshala.com/login/user',
    domainMatch: 'internshala.com',
    authCookieNames: ['is_logged_in', 'student_id', 'user_id', 'remember_me'],
    localStorageHints: ['student', 'user', 'token', 'logged'],
    description: 'Persistent Internshala candidate session for direct Kolkata & India WFH applications.',
  },
];

let sharedPersistentContext: BrowserContext | null = null;
let sharedPersistentContextUserHash: string | null = null;
let contextLaunchPromise: Promise<BrowserContext> | null = null;
const sessions = new Map<string, InternalAgentSession>();

export function resolveChromiumExecutablePath(): string | undefined {
  const candidates: string[] = [];

  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    candidates.push(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH);
  }

  candidates.push(
    '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
    '/ms-playwright/chrome-linux64/chrome'
  );

  const scanRoots = [
    '/ms-playwright',
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright'),
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
    '/root/.cache/ms-playwright',
    '/home/appuser/.cache/ms-playwright',
  ];

  for (const root of scanRoots) {
    try {
      if (!fs.existsSync(root)) continue;
      const entries = fs.readdirSync(root);
      for (const entry of entries) {
        if (!entry.startsWith('chromium')) continue;
        candidates.push(path.join(root, entry, 'chrome-win64', 'chrome.exe'));
        candidates.push(path.join(root, entry, 'chrome-win', 'chrome.exe'));
        candidates.push(path.join(root, entry, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'));
        candidates.push(path.join(root, entry, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'));
        candidates.push(path.join(root, entry, 'chrome-linux64', 'chrome'));
        candidates.push(path.join(root, entry, 'chrome-linux', 'chrome'));
        candidates.push(path.join(root, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
        candidates.push(path.join(root, entry, 'chrome-headless-shell-linux', 'chrome-headless-shell'));
        candidates.push(path.join(root, entry, 'chrome-linux', 'headless_shell'));
      }
    } catch {
      // ignore unreadable cache paths
    }
  }

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  }

  candidates.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome');

  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p)) return p;
    } catch {
      // ignore
    }
  }

  try {
    const defaultPath = chromium.executablePath();
    if (defaultPath && fs.existsSync(defaultPath)) return defaultPath;
  } catch {
    // ignore
  }

  return undefined;
}

export function getBrowserAgentStatus() {
  const execPath = resolveChromiumExecutablePath();
  return {
    available: Boolean(execPath),
    engine: 'Persistent Secondary Chromium (Non-Incognito)',
    persistentProfile: true,
    activeSessions: sessions.size,
  };
}

function isBlockedTrackerOrMediaUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (BLOCKED_TRACKER_HOSTS.some((d) => host === d || host.endsWith(`.${d}`))) {
      return true;
    }
    const lowerPath = parsed.pathname.toLowerCase();
    if (/\.(mp4|webm|avi|mov|m4v)$/.test(lowerPath)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

interface SavedStorageState {
  cookies?: Array<{
    name: string;
    value: string;
    domain: string;
    path: string;
    expires: number;
    httpOnly: boolean;
    secure: boolean;
    sameSite: 'Strict' | 'Lax' | 'None';
  }>;
  origins?: Array<{
    origin: string;
    localStorage: Array<{ name: string; value: string }>;
  }>;
}

function readSavedStorageState(accountEmail?: string): SavedStorageState | null {
  try {
    const file = getUserStorageStateFile(accountEmail);
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw) as SavedStorageState;
  } catch {
    return null;
  }
}

async function persistStorageStateSnapshot(ctx: BrowserContext, accountEmail?: string): Promise<void> {
  try {
    const storageFile = getUserStorageStateFile(accountEmail);
    const fresh = (await ctx.storageState()) as SavedStorageState;
    const existing = readSavedStorageState(accountEmail);

    // Merge origins so localStorage tokens from portals not currently open in a tab are never dropped
    const originMap = new Map<string, Array<{ name: string; value: string }>>();
    for (const o of existing?.origins || []) {
      if (o.origin && Array.isArray(o.localStorage) && o.localStorage.length > 0) {
        originMap.set(o.origin, o.localStorage);
      }
    }
    for (const o of fresh.origins || []) {
      if (o.origin && Array.isArray(o.localStorage) && o.localStorage.length > 0) {
        const prev = originMap.get(o.origin) || [];
        const mergedItems = new Map<string, string>();
        for (const item of prev) {
          if (item.name) mergedItems.set(item.name, item.value);
        }
        for (const item of o.localStorage) {
          if (item.name) mergedItems.set(item.name, item.value);
        }
        originMap.set(
          o.origin,
          Array.from(mergedItems.entries()).map(([name, value]) => ({ name, value }))
        );
      }
    }

    // Also pull live localStorage directly from every open http(s) page in case storageState missed an SPA origin
    for (const pg of ctx.pages()) {
      try {
        if (pg.isClosed()) continue;
        const pageUrl = pg.url();
        if (!/^https?:\/\//i.test(pageUrl)) continue;
        const pageOrigin = new URL(pageUrl).origin;
        const entries = await pg.evaluate(() => {
          const out: Array<{ name: string; value: string }> = [];
          try {
            for (let i = 0; i < window.localStorage.length; i++) {
              const key = window.localStorage.key(i);
              if (key) {
                out.push({ name: key, value: window.localStorage.getItem(key) || '' });
              }
            }
          } catch {
            // ignore
          }
          return out;
        });
        if (entries.length > 0) {
          const prev = originMap.get(pageOrigin) || [];
          const mergedItems = new Map<string, string>();
          for (const item of prev) {
            if (item.name) mergedItems.set(item.name, item.value);
          }
          for (const item of entries) {
            if (item.name) mergedItems.set(item.name, item.value);
          }
          originMap.set(
            pageOrigin,
            Array.from(mergedItems.entries()).map(([name, value]) => ({ name, value }))
          );
        }
      } catch {
        // non-fatal
      }
    }

    // Merge existing saved cookies + fresh live context cookies so visiting one portal
    // NEVER wipes saved auth cookies for other portals (e.g., LinkedIn, Naukri, Apna, Google)
    const nowSec = Math.floor(Date.now() / 1000);
    const cookieMap = new Map<string, StoredCookie>();
    for (const c of existing?.cookies || []) {
      if (!c?.name || !c?.domain || !isCookieNotExpired(c.expires, nowSec)) continue;
      cookieMap.set(`${c.domain.toLowerCase()}|${c.path || '/'}|${c.name}`, c);
    }
    for (const c of fresh.cookies || []) {
      if (!c?.name || !c?.domain) continue;
      const key = `${c.domain.toLowerCase()}|${c.path || '/'}|${c.name}`;
      if (!isCookieNotExpired(c.expires, nowSec)) {
        cookieMap.delete(key);
      } else {
        cookieMap.set(key, c);
      }
    }
    const mergedCookies = expandPortalAuthCookies(Array.from(cookieMap.values()));

    const merged: SavedStorageState = {
      cookies: mergedCookies,
      origins: Array.from(originMap.entries()).map(([origin, localStorage]) => ({
        origin,
        localStorage,
      })),
    };
    fs.writeFileSync(storageFile, JSON.stringify(merged), { mode: 0o600 });
  } catch {
    // non-fatal
  }
}

async function restoreSavedOriginsIfMissing(ctx: BrowserContext, accountEmail?: string): Promise<void> {
  const saved = readSavedStorageState(accountEmail);
  if (!saved) return;

  try {
    if (Array.isArray(saved.cookies) && saved.cookies.length > 0) {
      const expanded = expandPortalAuthCookies(saved.cookies);
      const currentCookies = await ctx.cookies();
      const existingKeys = new Set(
        currentCookies.map((c) => `${c.domain.toLowerCase()}|${c.path || '/'}|${c.name}|${c.value}`)
      );
      const missingOrUpdated = expanded.filter(
        (c) => !existingKeys.has(`${c.domain.toLowerCase()}|${c.path || '/'}|${c.name}|${c.value}`)
      );
      if (missingOrUpdated.length > 0) {
        try {
          await ctx.addCookies(missingOrUpdated);
        } catch {
          for (const c of missingOrUpdated) {
            await ctx.addCookies([c]).catch(() => undefined);
          }
        }
      }
    }
  } catch {
    // ignore
  }

  // Hydrate saved localStorage tokens cleanly per origin (essential for SPA portals like Apna, Naukri, Shine)
  if (Array.isArray(saved.origins) && saved.origins.length > 0) {
    const originsPayload: Record<string, Array<{ name: string; value: string }>> = {};
    for (const o of saved.origins) {
      if (o.origin && Array.isArray(o.localStorage) && o.localStorage.length > 0) {
        originsPayload[o.origin] = o.localStorage;
      }
    }
    if (Object.keys(originsPayload).length > 0) {
      await ctx
        .addInitScript((map: Record<string, Array<{ name: string; value: string }>>) => {
          try {
            const entries = map[window.location.origin];
            if (!entries) return;
            for (const item of entries) {
              if (item.name && window.localStorage.getItem(item.name) === null) {
                window.localStorage.setItem(item.name, item.value);
              }
            }
          } catch {
            // ignore storage security errors
          }
        }, originsPayload)
        .catch(() => undefined);
    }
  }
}

export async function getPersistentBrowserContext(accountEmail?: string): Promise<BrowserContext> {
  const targetUserHash = getUserNamespaceHash(accountEmail);

  // If active user switched accounts, cleanly close the previous user's Chromium context first!
  if (sharedPersistentContext && sharedPersistentContextUserHash !== targetUserHash) {
    try {
      await sharedPersistentContext.close();
    } catch {
      // ignore close errors
    }
    sharedPersistentContext = null;
    sharedPersistentContextUserHash = null;
  }

  if (sharedPersistentContext && sharedPersistentContextUserHash === targetUserHash) {
    try {
      sharedPersistentContext.pages();
      return sharedPersistentContext;
    } catch {
      sharedPersistentContext = null;
      sharedPersistentContextUserHash = null;
    }
  }

  if (contextLaunchPromise) {
    await contextLaunchPromise.catch(() => undefined);
    if (sharedPersistentContext && sharedPersistentContextUserHash === targetUserHash) {
      return sharedPersistentContext;
    }
  }

  contextLaunchPromise = (async () => {
    let sparticuzArgs: string[] = [];
    let executablePath: string | undefined;

    if (process.env.VERCEL === '1') {
      const sparticuz = await import('@sparticuz/chromium');
      executablePath = await sparticuz.default.executablePath();
      sparticuzArgs = Array.isArray(sparticuz.default.args) ? sparticuz.default.args : [];
    } else {
      // 1. Prefer attaching to the user's own running Chrome browser via CDP (127.0.0.1:9222)
      //    so Cadence opens a new tab in their already-logged-in session instead of a separate browser.
      const cdpUrl = (process.env.CHROME_CDP_URL || 'http://127.0.0.1:9222').trim();
      if (cdpUrl) {
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 350);
          const probe = await fetch(`${cdpUrl.replace(/\/+$/, '')}/json/version`, { signal: ctrl.signal }).finally(() =>
            clearTimeout(timer)
          );
          if (probe.ok) {
            const cdpBrowser = await chromium.connectOverCDP(cdpUrl);
            const existingCtx = cdpBrowser.contexts()[0];
            if (existingCtx) {
              sharedPersistentContext = existingCtx;
              sharedPersistentContextUserHash = targetUserHash;
              return existingCtx;
            }
          }
        } catch {
          // User's Chrome not started with --remote-debugging-port=9222; fall back to persistent profile below
        }
      }

      executablePath = resolveChromiumExecutablePath();
    }

    if (!executablePath) {
      throw new PipelineError(
        'Headless Chromium runtime is not available on this server.',
        503,
        'BROWSER_UNAVAILABLE'
      );
    }

    const profileDir = getUserProfileDir(accountEmail);
    const meta = readSyncedBrowserMeta(accountEmail);
    const activeUserAgent = meta.userAgent || DEFAULT_CHROME_UA;

    // Remove stale SingletonLock if a previous container process exited abruptly
    for (const lockFile of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
      try {
        const lockPath = path.join(profileDir, lockFile);
        if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
      } catch {
        // ignore
      }
    }

    // Run headless in the backend by default so no separate Chrome window pops up on the user's desktop.
    // Set HEADLESS_BROWSER=false in .env only if you explicitly want to debug a visible Playwright window.
    const useHeadless = process.env.HEADLESS_BROWSER !== 'false';

    const ctx = await chromium.launchPersistentContext(profileDir, {
      executablePath,
      headless: useHeadless,
      viewport: VIEWPORT,
      userAgent: activeUserAgent,
      locale: 'en-IN',
      timezoneId: 'Asia/Kolkata',
      acceptDownloads: false,
      extraHTTPHeaders: {
        'Accept-Language': 'en-IN,en-US;q=0.9,en;q=0.8',
        'sec-ch-ua': deriveSecChUaHeader(activeUserAgent),
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': process.platform === 'darwin' ? '"macOS"' : '"Windows"',
      },
      args:
        process.env.VERCEL === '1'
          ? [...sparticuzArgs, '--disable-blink-features=AutomationControlled', '--no-first-run']
          : [
              '--no-sandbox',
              '--disable-setuid-sandbox',
              '--disable-dev-shm-usage',
              '--disable-blink-features=AutomationControlled',
              ...(useHeadless ? ['--disable-gpu', '--disable-software-rasterizer'] : []),
              '--disable-extensions',
              '--disable-background-networking',
              '--disable-default-apps',
              '--renderer-process-limit=2',
              '--no-first-run',
            ],
    });

    ctx.on('close', () => {
      if (sharedPersistentContext === ctx) {
        sharedPersistentContext = null;
        sharedPersistentContextUserHash = null;
      }
    });

    // SSRF Protection + Fast Ad/Tracker Blocker (all route calls catch-guarded so closing pages never crash Node!)
    await ctx.route('**/*', (route) => {
      const reqUrl = route.request().url();
      if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:') || reqUrl.startsWith('about:')) {
        void route.continue().catch(() => undefined);
        return;
      }
      try {
        assertSafePublicUrl(reqUrl);
      } catch {
        void route.abort('blockedbyclient').catch(() => undefined);
        return;
      }
      const rType = route.request().resourceType();
      if (rType === 'media' || isBlockedTrackerOrMediaUrl(reqUrl)) {
        void route.abort('blockedbyclient').catch(() => undefined);
        return;
      }
      void route.continue().catch(() => undefined);
    });

    // Stealth hardening: remove automation fingerprints that trigger Akamai/Cloudflare bot walls (e.g., Naukri)
    await ctx
      .addInitScript(() => {
        try {
          Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
          Object.defineProperty(navigator, 'languages', { get: () => ['en-IN', 'en-US', 'en'] });
          Object.defineProperty(navigator, 'platform', { get: () => 'Win32' });
          Object.defineProperty(navigator, 'plugins', {
            get: () => [
              { name: 'Chrome PDF Plugin', filename: 'internal-pdf-viewer' },
              { name: 'Chrome PDF Viewer', filename: 'mhjfbmdgcfjbbpaeojofohoefgiehjai' },
              { name: 'Native Client', filename: 'internal-nacl-plugin' },
            ],
          });
          if (!(window as unknown as { chrome?: unknown }).chrome) {
            Object.defineProperty(window, 'chrome', {
              value: { runtime: {}, app: { isInstalled: false } },
              configurable: true,
            });
          }
        } catch {
          // ignore
        }
      })
      .catch(() => undefined);

    await restoreSavedOriginsIfMissing(ctx, accountEmail);
    sharedPersistentContext = ctx;
    sharedPersistentContextUserHash = targetUserHash;
    return ctx;
  })();

  try {
    return await contextLaunchPromise;
  } finally {
    contextLaunchPromise = null;
  }
}

export async function getConnectedPortalSessions(accountEmail?: string): Promise<PortalSessionStatus[]> {
  const cleanAccountEmail = normalizeAccountEmail(accountEmail);
  const targetUserHash = getUserNamespaceHash(cleanAccountEmail || undefined);
  const nowSec = Math.floor(Date.now() / 1000);

  try {
    // Fast non-blocking read directly from the user's persisted storage-state.json (<5ms),
    // merged with live context cookies ONLY if this exact user's Chromium context is already running.
    const savedState = readSavedStorageState(cleanAccountEmail || undefined);
    const cookieMap = new Map<string, StoredCookie>();
    for (const c of savedState?.cookies || []) {
      if (!c?.name || !c?.domain || !isCookieNotExpired(c.expires, nowSec)) continue;
      cookieMap.set(`${c.domain.toLowerCase()}|${c.path || '/'}|${c.name}`, c);
    }

    if (sharedPersistentContext && sharedPersistentContextUserHash === targetUserHash) {
      try {
        const liveCookies = await sharedPersistentContext.cookies();
        for (const c of liveCookies) {
          if (!c?.name || !c?.domain || !isCookieNotExpired(c.expires, nowSec)) continue;
          cookieMap.set(`${c.domain.toLowerCase()}|${c.path || '/'}|${c.name}`, c as StoredCookie);
        }
      } catch {
        // context may be closing; disk snapshot remains valid
      }
    }

    const cookies = Array.from(cookieMap.values());
    const origins = savedState?.origins || [];
    const syncedProfiles = readSyncedPortalProfiles(cleanAccountEmail || undefined);

    return PORTAL_LOGIN_CATALOG.map((portal) => {
      const domainCookies = cookies.filter((c) => {
        const dom = (c.domain || '').toLowerCase().replace(/^\./, '');
        return dom === portal.domainMatch || dom.endsWith(`.${portal.domainMatch}`);
      });
      const matchingAuthCookies = domainCookies.filter(
        (c) =>
          portal.authCookieNames.some((name) => c.name.toLowerCase().includes(name.toLowerCase())) &&
          String(c.value || '').length >= 4
      );
      const hasAuthCookie = matchingAuthCookies.length > 0;

      // Also inspect SPA localStorage tokens (critical for Apna.co, Naukri, Shine, etc.)
      const matchingOrigins = origins.filter((o) => {
        try {
          const host = new URL(o.origin).hostname.toLowerCase();
          return host === portal.domainMatch || host.endsWith(`.${portal.domainMatch}`);
        } catch {
          return false;
        }
      });
      const hasLocalStorageAuth = matchingOrigins.some((o) =>
        (o.localStorage || []).some((item) => {
          const k = (item.name || '').toLowerCase();
          const v = String(item.value || '').trim();
          if (v.length < 6 || v === 'false' || v === 'null' || v === 'undefined' || v === '{}' || v === '[]') {
            return false;
          }
          if (v.startsWith('eyJ') && v.includes('.')) return true;
          return portal.localStorageHints.some((hint) => k.includes(hint));
        })
      );

      // Compute primary auth cookie expiry date if available
      const datedAuthExpiries = matchingAuthCookies
        .map((c) => c.expires)
        .filter((exp) => typeof exp === 'number' && Number.isFinite(exp) && exp > nowSec);
      const maxExpirySec = datedAuthExpiries.length > 0 ? Math.max(...datedAuthExpiries) : 0;

      const credSummary = getPortalCredentialSummary(portal.key, cleanAccountEmail || undefined);
      const synced = syncedProfiles[portal.key];
      return {
        key: portal.key,
        name: portal.name,
        loginUrl: portal.loginUrl,
        connected: hasAuthCookie || hasLocalStorageAuth,
        description: portal.description,
        hasSavedCredentials: credSummary.hasSavedCredentials,
        savedIdentifierMasked: credSummary.savedIdentifierMasked,
        hasSavedPassword: credSummary.hasSavedPassword,
        syncedAccountName: synced?.accountName,
        syncedAccountEmail: synced?.accountEmail || (hasAuthCookie || hasLocalStorageAuth ? cleanAccountEmail || undefined : undefined),
        syncedHeadline: synced?.headline,
        syncedAt: synced?.syncedAt,
        cookieCount: domainCookies.length,
        cookieExpiresAt: maxExpirySec > 0 ? new Date(maxExpirySec * 1000).toISOString() : undefined,
      };
    });
  } catch {
    const syncedProfiles = readSyncedPortalProfiles(cleanAccountEmail || undefined);
    return PORTAL_LOGIN_CATALOG.map((p) => {
      const credSummary = getPortalCredentialSummary(p.key, cleanAccountEmail || undefined);
      const synced = syncedProfiles[p.key];
      return {
        key: p.key,
        name: p.name,
        loginUrl: p.loginUrl,
        connected: false,
        description: p.description,
        hasSavedCredentials: credSummary.hasSavedCredentials,
        savedIdentifierMasked: credSummary.savedIdentifierMasked,
        hasSavedPassword: credSummary.hasSavedPassword,
        syncedAccountName: synced?.accountName,
        syncedAccountEmail: synced?.accountEmail,
        syncedHeadline: synced?.headline,
        syncedAt: synced?.syncedAt,
        cookieCount: 0,
      };
    });
  }
}

async function extractPortalProfileFromPage(
  page: Page,
  portalKey: PortalLoginKey,
  fallbackEmail?: string
): Promise<SyncedPortalProfile> {
  try {
    const raw = await page.evaluate((key: string) => {
      const text = (document.body?.innerText || '').slice(0, 4000);
      const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
      let name = '';
      let headline = '';

      if (key === 'google') {
        const welcome = text.match(/Welcome,\s+([A-Za-z][A-Za-z\s.'-]{1,50})/i);
        if (welcome) name = welcome[1].trim();
      } else if (key === 'linkedin') {
        const nameEl =
          document.querySelector('.feed-identity-module__actor-meta a, .profile-card-name, h3.profile-card-name') ||
          document.querySelector('h1');
        if (nameEl?.textContent) name = nameEl.textContent.trim();
        const headEl = document.querySelector('.feed-identity-module__headline, .profile-card-headline');
        if (headEl?.textContent) headline = headEl.textContent.trim();
      } else if (key === 'naukri') {
        const nameEl = document.querySelector(
          '.info__heading, .user-name, [class*="fullname" i], [class*="profile-name" i], h1'
        );
        if (nameEl?.textContent) name = nameEl.textContent.trim();
        const headEl = document.querySelector('.info__sub-heading, [class*="designation" i], [class*="headline" i]');
        if (headEl?.textContent) headline = headEl.textContent.trim();
      } else if (key === 'internshala' || key === 'shine' || key === 'apna') {
        const nameEl = document.querySelector(
          '[class*="profile-name" i], [class*="user-name" i], [class*="student-name" i], h1, h2'
        );
        if (nameEl?.textContent) name = nameEl.textContent.trim();
      }

      const cleanName = name.replace(/\s+/g, ' ').trim();
      const safeName =
        cleanName.length >= 2 &&
        cleanName.length <= 60 &&
        !/^(sign in|log in|login|register|join|naukri|linkedin|shine|apna|internshala|google)$/i.test(cleanName)
          ? cleanName
          : '';

      return {
        name: safeName,
        email: emailMatch ? emailMatch[0] : '',
        headline: headline.replace(/\s+/g, ' ').trim().slice(0, 120),
      };
    }, portalKey);

    const savedCred = getPortalCredentialRaw(portalKey, fallbackEmail);
    const resolvedEmail = raw.email || savedCred?.identifier || fallbackEmail || undefined;
    const profileMeta: SyncedPortalProfile = {
      accountName: raw.name || undefined,
      accountEmail: resolvedEmail,
      headline: raw.headline || undefined,
      syncedAt: new Date().toISOString(),
    };
    saveSyncedPortalProfile(portalKey, profileMeta, fallbackEmail);
    return profileMeta;
  } catch {
    const savedCred = getPortalCredentialRaw(portalKey, fallbackEmail);
    const fallbackMeta: SyncedPortalProfile = {
      accountEmail: savedCred?.identifier || fallbackEmail || undefined,
      syncedAt: new Date().toISOString(),
    };
    saveSyncedPortalProfile(portalKey, fallbackMeta, fallbackEmail);
    return fallbackMeta;
  }
}

async function fetchAndCachePortalAccountData(
  ctx: BrowserContext,
  portalKey: PortalLoginKey,
  fallbackEmail?: string,
  existingPage?: Page
): Promise<SyncedPortalProfile> {
  // Akamai protection on Naukri blocks background headless navigation to mnjuser/homepage with "Access Denied".
  // When Naukri cookies are already present from Chrome Sync, trust them cleanly instead of hitting Akamai.
  if (portalKey === 'naukri' && (!existingPage || existingPage.isClosed())) {
    const savedCred = getPortalCredentialRaw('naukri', fallbackEmail);
    const meta: SyncedPortalProfile = {
      accountEmail: savedCred?.identifier || fallbackEmail || undefined,
      syncedAt: new Date().toISOString(),
    };
    saveSyncedPortalProfile('naukri', meta, fallbackEmail);
    return meta;
  }

  if (existingPage && !existingPage.isClosed()) {
    const currentPortal = detectPortalKeyFromUrl(existingPage.url());
    if (currentPortal === portalKey) {
      return extractPortalProfileFromPage(existingPage, portalKey, fallbackEmail);
    }
  }
  const page = await ctx.newPage();
  try {
    const dashUrl = PORTAL_DASHBOARD_URLS[portalKey];
    await page.goto(dashUrl, { waitUntil: 'domcontentloaded', timeout: 11000 }).catch(() => undefined);
    await page.waitForTimeout(900);
    const bodyText = await page.evaluate(() => (document.body?.innerText || '').slice(0, 600)).catch(() => '');
    if (/access denied|reference #/i.test(bodyText)) {
      const safeMeta: SyncedPortalProfile = {
        accountEmail: fallbackEmail || undefined,
        syncedAt: new Date().toISOString(),
      };
      saveSyncedPortalProfile(portalKey, safeMeta, fallbackEmail);
      return safeMeta;
    }
    return await extractPortalProfileFromPage(page, portalKey, fallbackEmail);
  } finally {
    await page.close().catch(() => undefined);
  }
}

export async function saveAndVerifyPortalSessions(
  portalKey?: PortalLoginKey,
  accountEmail?: string
): Promise<PortalSessionStatus[]> {
  const cleanEmail = normalizeAccountEmail(accountEmail) || undefined;
  const ctx = await getPersistentBrowserContext(cleanEmail);
  await persistStorageStateSnapshot(ctx, cleanEmail);
  const statuses = await getConnectedPortalSessions(cleanEmail);
  if (portalKey) {
    const matched = statuses.find((s) => s.key === portalKey);
    if (matched?.connected) {
      const openPage = ctx.pages().find((p) => !p.isClosed() && detectPortalKeyFromUrl(p.url()) === portalKey);
      await fetchAndCachePortalAccountData(ctx, portalKey, cleanEmail, openPage).catch(() => undefined);
      return getConnectedPortalSessions(cleanEmail);
    }
  }
  return statuses;
}

const SUPPORTED_CHROMIUM_PORTALS = new Set<PortalLoginKey>(['linkedin', 'naukri', 'apna']);

export function detectPortalKeyFromUrl(url: string): PortalLoginKey | null {
  try {
    const host = new URL(url).hostname.toLowerCase();
    for (const p of PORTAL_LOGIN_CATALOG) {
      if (host === p.domainMatch || host.endsWith(`.${p.domainMatch}`)) {
        return p.key;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function isSupportedChromiumJobPortalUrl(url: string, allowGoogleSso = false): boolean {
  const key = detectPortalKeyFromUrl(url);
  if (key && SUPPORTED_CHROMIUM_PORTALS.has(key)) {
    return true;
  }
  if (allowGoogleSso && key === 'google') {
    return true;
  }
  return false;
}

/**
 * Automatically selects ONLY the currently signed-in active user's account on Google's "Choose an account" screen.
 * Never clicks another user's email tile.
 */
async function autoSelectActiveGoogleAccountOnPage(
  targetPage: Page,
  activeEmail?: string
): Promise<{ selected: boolean; message: string }> {
  if (!/accounts\.google\.com/i.test(targetPage.url())) {
    return { selected: false, message: '' };
  }
  const cleanEmail = normalizeAccountEmail(activeEmail);
  if (!cleanEmail) return { selected: false, message: '' };

  try {
    await targetPage.waitForTimeout(600);
    // 1. Click ONLY the exact tile matching the signed-in user's email
    const exactTile = targetPage
      .locator(
        `[data-identifier="${cleanEmail}" i], [data-email="${cleanEmail}" i], li:has-text("${cleanEmail}"), div[role="link"]:has-text("${cleanEmail}")`
      )
      .first();
    if (await exactTile.isVisible({ timeout: 1500 }).catch(() => false)) {
      await exactTile.click({ timeout: 2500 }).catch(() => undefined);
      await targetPage.waitForTimeout(1500);
      const confirmBtn = targetPage
        .locator('button:has-text("Continue"):visible, button:has-text("Allow"):visible, button:has-text("Confirm"):visible')
        .first();
      if (await confirmBtn.isVisible({ timeout: 1200 }).catch(() => false)) {
        await confirmBtn.click({ timeout: 2500 }).catch(() => undefined);
        await targetPage.waitForTimeout(1600);
      }
      return { selected: true, message: `Automatically selected your active Google account (${cleanEmail}).` };
    }

    // 2. If chooser is open with a different account only, click "Use another account" so foreign accounts are never chosen
    const useAnother = targetPage
      .locator('li:has-text("Use another account"), div[role="link"]:has-text("Use another account")')
      .first();
    if (await useAnother.isVisible({ timeout: 1000 }).catch(() => false)) {
      await useAnother.click({ timeout: 2500 }).catch(() => undefined);
      await targetPage.waitForTimeout(1200);
    }
    return { selected: false, message: '' };
  } catch {
    return { selected: false, message: '' };
  }
}

/**
 * Server-side encrypted credential auto-sign-in helper.
 * Fills email/username/phone & password directly in Playwright without ever exposing passwords
 * to LLM prompts, client API responses, or step logs.
 */
async function attemptPortalAutoFillLogin(
  page: Page,
  currentUrl: string,
  fallbackAccountEmail?: string,
  preferredPortalKey?: PortalLoginKey
): Promise<{
  attempted: boolean;
  submitted: boolean;
  needsOtpOr2fa: boolean;
  portalKey?: PortalLoginKey;
  message: string;
}> {
  const portalKey = preferredPortalKey || detectPortalKeyFromUrl(currentUrl);
  if (!portalKey) {
    return { attempted: false, submitted: false, needsOtpOr2fa: false, message: 'No matching portal.' };
  }

  const cleanActiveEmail = normalizeAccountEmail(fallbackAccountEmail) || undefined;
  const saved = getPortalCredentialRaw(portalKey, cleanActiveEmail);
  const googleSaved = getPortalCredentialRaw('google', cleanActiveEmail);
  const identifier = (
    saved?.identifier ||
    (portalKey === 'google' ? cleanActiveEmail : '') ||
    cleanActiveEmail ||
    googleSaved?.identifier ||
    ''
  ).trim();
  const password = (saved?.password || (portalKey === 'google' ? googleSaved?.password : '') || '').trim();

  if (!identifier && !password) {
    return {
      attempted: false,
      submitted: false,
      needsOtpOr2fa: false,
      portalKey,
      message: 'No saved login credentials or account email available yet.',
    };
  }

  try {
    // Wait briefly for SPA login fields to hydrate
    await page.waitForTimeout(700);

    // Special Google Account Chooser + 2-step Sign-In flow (strictly active user only!)
    if (portalKey === 'google' || /accounts\.google\.com/i.test(page.url())) {
      const chooserRes = await autoSelectActiveGoogleAccountOnPage(page, identifier);
      if (chooserRes.selected) {
        return {
          attempted: true,
          submitted: true,
          needsOtpOr2fa: false,
          portalKey: 'google',
          message: chooserRes.message,
        };
      }
      const emailField = page
        .locator('input[type="email"], input[name="identifier"], input#identifierId')
        .first();
      const emailVisible = await emailField.isVisible({ timeout: 2500 }).catch(() => false);
      if (emailVisible && identifier) {
        await emailField.fill(identifier, { timeout: 3000 });
        await page.waitForTimeout(250);
        const nextBtn = page
          .locator('#identifierNext button, #identifierNext, button:has-text("Next")')
          .first();
        if (await nextBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
          await nextBtn.click({ timeout: 3000 }).catch(() => undefined);
          await page.waitForTimeout(2000);
        }
      }

      const passField = page.locator('input[type="password"]:visible').first();
      const passVisible = await passField.isVisible({ timeout: 3000 }).catch(() => false);
      if (passVisible && password) {
        await passField.fill(password, { timeout: 3000 });
        await page.waitForTimeout(250);
        const passNext = page
          .locator('#passwordNext button, #passwordNext, button:has-text("Next")')
          .first();
        if (await passNext.isVisible({ timeout: 1500 }).catch(() => false)) {
          await passNext.click({ timeout: 3000 }).catch(() => undefined);
          await page.waitForTimeout(2600);
        }
        return {
          attempted: true,
          submitted: true,
          needsOtpOr2fa: true,
          portalKey: 'google',
          message: 'Submitted saved Google email & password into persistent secondary browser.',
        };
      }

      return {
        attempted: emailVisible,
        submitted: false,
        needsOtpOr2fa: true,
        portalKey: 'google',
        message: emailVisible
          ? 'Pre-filled your signed-in Google email. Enter password or confirm Google 2-Step prompt once.'
          : 'Google verification screen requires one-time confirmation.',
      };
    }

    // Standard Job Portal Sign-In (Naukri, LinkedIn, Internshala, Shine, Apna)
    let filledId = false;
    let filledPass = false;

    const idSelectors = [
      'input[type="email"]:visible',
      'input[name*="email" i]:visible',
      'input[id*="email" i]:visible',
      'input[id*="username" i]:visible',
      'input[name*="user" i]:visible',
      'input[placeholder*="email" i]:visible',
      'input[placeholder*="username" i]:visible',
      'input[type="tel"]:visible',
      'input[placeholder*="mobile" i]:visible',
      'input[placeholder*="phone" i]:visible',
      'input[type="text"]:visible',
    ];

    if (identifier) {
      for (const sel of idSelectors) {
        const loc = page.locator(sel).first();
        const visible = await loc.isVisible({ timeout: 600 }).catch(() => false);
        if (!visible) continue;
        // Never accidentally type into a search bar!
        const meta = await loc
          .evaluate((el) => {
            const inp = el as HTMLInputElement;
            return `${inp.name} ${inp.id} ${inp.placeholder} ${inp.getAttribute('aria-label') || ''}`.toLowerCase();
          })
          .catch(() => '');
        if (/\b(search|keyword|job title|skill|location|city)\b/.test(meta)) continue;
        await loc.fill(identifier, { timeout: 2500 }).catch(() => undefined);
        filledId = true;
        break;
      }
    }

    const passLocator = page.locator('input[type="password"]:visible').first();
    const passVisible = await passLocator.isVisible({ timeout: 1200 }).catch(() => false);
    if (passVisible && password) {
      await passLocator.fill(password, { timeout: 2500 }).catch(() => undefined);
      filledPass = true;
    }

    if (!filledId && !filledPass) {
      return {
        attempted: false,
        submitted: false,
        needsOtpOr2fa: false,
        portalKey,
        message: 'No visible login inputs found on this screen.',
      };
    }

    // Click primary Login / Sign In / Continue button ONLY if we filled a password (never auto-trigger mobile OTPs like Apna)
    const canSubmit = filledPass;
    if (canSubmit) {
      const submitSelectors = [
        'button[type="submit"]:visible',
        'button:has-text("Login"):visible',
        'button:has-text("Log in"):visible',
        'button:has-text("Sign in"):visible',
        'button:has-text("Continue"):visible',
        'button:has-text("Send OTP"):visible',
        'input[type="submit"]:visible',
      ];
      for (const sSel of submitSelectors) {
        const btn = page.locator(sSel).first();
        if (await btn.isVisible({ timeout: 600 }).catch(() => false)) {
          await btn.click({ timeout: 3000 }).catch(async () => {
            await btn.click({ timeout: 2000, force: true });
          });
          await page.waitForTimeout(2400);
          return {
            attempted: true,
            submitted: true,
            needsOtpOr2fa: portalKey === 'apna' && !filledPass,
            portalKey,
            message: filledPass
              ? `Auto-filled saved credentials and submitted ${portalKey} sign-in.`
              : `Pre-filled your phone/email on ${portalKey} and triggered verification.`,
          };
        }
      }
    }

    return {
      attempted: true,
      submitted: false,
      needsOtpOr2fa: !filledPass,
      portalKey,
      message: filledId
        ? `Pre-filled your login identifier on ${portalKey}.`
        : `Ready for sign-in on ${portalKey}.`,
    };
  } catch {
    return {
      attempted: false,
      submitted: false,
      needsOtpOr2fa: true,
      portalKey,
      message: 'Could not auto-fill login form automatically.',
    };
  }
}

/**
 * Headless 1-click "Connect & Auto-Sign-In" directly from Settings.
 * Logs in using encrypted vault credentials (or existing Google SSO) without leaving Settings!
 * Only opens an interactive verification tab if the portal enforces a 1-time OTP / 2FA challenge.
 */
export async function autoConnectPortalSession(params: {
  portalKey: PortalLoginKey;
  identifier?: string;
  password?: string;
  accountEmail?: string;
}): Promise<AutoConnectPortalResult> {
  const portal = PORTAL_LOGIN_CATALOG.find((p) => p.key === params.portalKey);
  if (!portal) {
    throw new PipelineError('Unknown portal key.', 400, 'INVALID_PORTAL');
  }

  const cleanAccountEmail = normalizeAccountEmail(params.accountEmail) || undefined;

  // Save/update encrypted credentials scoped strictly to this active user
  if ((params.identifier && params.identifier.trim()) || (params.password && params.password.length > 0)) {
    savePortalCredential({
      portalKey: params.portalKey,
      identifier: params.identifier || cleanAccountEmail || '',
      password: params.password,
      accountEmail: cleanAccountEmail,
    });
  } else if (params.portalKey === 'google' && cleanAccountEmail) {
    const existing = getPortalCredentialRaw('google', cleanAccountEmail);
    if (!existing?.identifier) {
      savePortalCredential({
        portalKey: 'google',
        identifier: cleanAccountEmail,
        accountEmail: cleanAccountEmail,
      });
    }
  }

  // Check if already signed in first — and refresh synced profile data for this account!
  const initialPortals = await getConnectedPortalSessions(cleanAccountEmail);
  const already = initialPortals.find((p) => p.key === params.portalKey);
  if (already?.connected) {
    const ctx = await getPersistentBrowserContext(cleanAccountEmail);
    const fetched = await fetchAndCachePortalAccountData(
      ctx,
      params.portalKey,
      cleanAccountEmail || params.identifier
    ).catch(() => undefined);
    const refreshedPortals = await getConnectedPortalSessions(cleanAccountEmail);
    const label = [fetched?.accountName, fetched?.accountEmail].filter(Boolean).join(' · ');
    return {
      portalKey: params.portalKey,
      connected: true,
      needsHumanVerification: false,
      message: label
        ? `${portal.name} is signed in and synced (${label}).`
        : `${portal.name} is already connected and ready.`,
      portals: refreshedPortals,
    };
  }

  // Fail-fast for portals that aggressively block headless automated login (prevents 15-20s hangs)
  if (params.portalKey === 'naukri' || params.portalKey === 'linkedin') {
    return {
      portalKey: params.portalKey,
      connected: false,
      needsHumanVerification: true,
      message: `${portal.name} blocks automated background logins — use 1-Click Chrome Sync or Sign In Here for instant session connection.`,
      portals: initialPortals,
    };
  }

  const ctx = await getPersistentBrowserContext(cleanAccountEmail);
  const page = await ctx.newPage();

  async function completeGoogleAccountChooserOnPage(targetPage: Page, targetEmail?: string): Promise<void> {
    // Strictly select ONLY the active user's account — never pick a different user's tile!
    await autoSelectActiveGoogleAccountOnPage(targetPage, targetEmail || cleanAccountEmail);
  }

  try {
    let targetUrl = portal.loginUrl;
    if (params.portalKey === 'google' && cleanAccountEmail) {
      targetUrl = `https://accounts.google.com/ServiceLogin?Email=${encodeURIComponent(cleanAccountEmail)}`;
    }
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 14000 });
    await page.waitForTimeout(900);

    // If Google is already signed in and no separate password is saved for this portal, try 1-click Google SSO first
    const googleConnected = initialPortals.find((p) => p.key === 'google')?.connected;
    const savedCred = getPortalCredentialRaw(params.portalKey, cleanAccountEmail);
    const targetEmail = (params.identifier || savedCred?.identifier || cleanAccountEmail || '').trim();
    let triedGoogleSso = false;

    if (params.portalKey !== 'google' && googleConnected && !savedCred?.password) {
      const googleBtn = page
        .locator(
          'button:has-text("Google"):visible, a:has-text("Google"):visible, [aria-label*="Google" i]:visible, .google-btn:visible, [class*="google" i][role="button"]:visible'
        )
        .first();
      if (await googleBtn.isVisible({ timeout: 1800 }).catch(() => false)) {
        const popupPromise = ctx.waitForEvent('page', { timeout: 3000 }).catch(() => null);
        await googleBtn.click({ timeout: 3000 }).catch(() => undefined);
        const popup = await popupPromise;
        if (popup) {
          await popup.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => undefined);
          await completeGoogleAccountChooserOnPage(popup, targetEmail);
          await popup.waitForTimeout(1500).catch(() => undefined);
          if (!popup.isClosed()) {
            await popup.close().catch(() => undefined);
          }
          await page.waitForTimeout(1600);
        } else {
          await completeGoogleAccountChooserOnPage(page, targetEmail);
          await page.waitForTimeout(1800);
        }
        triedGoogleSso = true;
      }
    }

    if (!triedGoogleSso) {
      await attemptPortalAutoFillLogin(page, page.url(), cleanAccountEmail, params.portalKey);
      await page.waitForTimeout(1800);
      if (params.portalKey === 'google') {
        await completeGoogleAccountChooserOnPage(page, targetEmail);
      }
    }

    await persistStorageStateSnapshot(ctx, cleanAccountEmail);
    let updatedPortals = await getConnectedPortalSessions(cleanAccountEmail);
    const nowConnected = Boolean(updatedPortals.find((p) => p.key === params.portalKey)?.connected);

    if (nowConnected) {
      const fetched = await fetchAndCachePortalAccountData(
        ctx,
        params.portalKey,
        cleanAccountEmail || targetEmail,
        page
      ).catch(() => undefined);
      updatedPortals = await getConnectedPortalSessions(cleanAccountEmail);
      await page.close().catch(() => undefined);
      const label = [fetched?.accountName, fetched?.accountEmail].filter(Boolean).join(' · ');
      return {
        portalKey: params.portalKey,
        connected: true,
        needsHumanVerification: false,
        message: label
          ? `${portal.name} connected (${label}).`
          : `${portal.name} connected and ready for automatic applications.`,
        portals: updatedPortals,
      };
    }

    await page.close().catch(() => undefined);
    return {
      portalKey: params.portalKey,
      connected: false,
      needsHumanVerification: true,
      message:
        params.portalKey === 'google'
          ? `Use 1-Click Chrome Sync above to connect your signed-in Chrome Google account cleanly, or complete verification inline.`
          : `${portal.name} needs a quick 1-time verification. Use 1-Click Chrome Sync above or finish sign-in in the popup.`,
      portals: updatedPortals,
    };
  } catch (err) {
    await page.close().catch(() => undefined);
    const portals = await getConnectedPortalSessions(cleanAccountEmail);
    return {
      portalKey: params.portalKey,
      connected: false,
      needsHumanVerification: true,
      message:
        err instanceof Error
          ? `Could not connect ${portal.name} automatically (${err.message.slice(0, 80)}). Use 1-Click Chrome Sync or Sign In Here.`
          : `Could not connect ${portal.name}.`,
      portals,
    };
  }
}

export function savePortalVaultCredentials(params: {
  portalKey: PortalLoginKey;
  identifier: string;
  password?: string;
  accountEmail?: string;
}) {
  return savePortalCredential({
    ...params,
    accountEmail: normalizeAccountEmail(params.accountEmail) || undefined,
  });
}

export function deletePortalVaultCredentials(portalKey: PortalLoginKey, accountEmail?: string) {
  return deletePortalCredential(portalKey, normalizeAccountEmail(accountEmail) || undefined);
}

export function clearAllPortalVaultCredentials(accountEmail?: string) {
  return clearAllPortalCredentials(normalizeAccountEmail(accountEmail) || undefined);
}

export interface ImportedCookieInput {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: number;
  expirationDate?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
}

function isAllowedPortalDomain(domain: string): PortalLoginKey | null {
  const clean = (domain || '').trim().toLowerCase().replace(/^\./, '');
  if (!clean) return null;
  for (const portal of PORTAL_LOGIN_CATALOG) {
    if (clean === portal.domainMatch || clean.endsWith(`.${portal.domainMatch}`)) {
      return portal.key;
    }
  }
  return null;
}

function normalizeSameSite(raw?: string): 'Strict' | 'Lax' | 'None' {
  const v = (raw || '').toLowerCase();
  if (v === 'strict') return 'Strict';
  if (v === 'none' || v === 'no_restriction') return 'None';
  return 'Lax';
}

/**
 * Imports allowlisted session cookies and SPA localStorage directly from the user's
 * real Main Chrome browser (via the Companion Extension or pasted Cookie-Editor JSON / cookie string).
 * Strictly filters to the 6 supported job-portal domains and never logs or echoes cookie values.
 */
export async function importPortalSessionCookies(params: {
  cookies?: ImportedCookieInput[];
  cookieHeader?: string;
  portalKey?: PortalLoginKey;
  origins?: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
  accountEmail?: string;
  userAgent?: string;
}): Promise<{
  importedCount: number;
  importedOrigins: number;
  connectedKeys: PortalLoginKey[];
  portals: PortalSessionStatus[];
}> {
  const cleanEmail = normalizeAccountEmail(params.accountEmail) || undefined;
  if (params.userAgent && typeof params.userAgent === 'string') {
    saveSyncedBrowserMeta(cleanEmail, { userAgent: params.userAgent });
  }

  const ctx = process.env.VERCEL === '1' ? null : await getPersistentBrowserContext(cleanEmail);
  const touchedKeys = new Set<PortalLoginKey>();

  const sanitizedCookies: Array<{
    name: string;
    value: string;
    domain: string;
    path: string;
    expires: number;
    httpOnly: boolean;
    secure: boolean;
    sameSite: 'Strict' | 'Lax' | 'None';
  }> = [];

  // 1. Structured cookies array (Chrome Extension or Cookie-Editor JSON export)
  if (Array.isArray(params.cookies)) {
    for (const raw of params.cookies.slice(0, 600)) {
      if (!raw || typeof raw.name !== 'string' || typeof raw.value !== 'string') continue;
      const name = raw.name.trim();
      const value = raw.value;
      if (!name || name.length > 256 || value.length > 8192) continue;

      let domain = typeof raw.domain === 'string' ? raw.domain.trim() : '';
      if (!domain && params.portalKey) {
        const portal = PORTAL_LOGIN_CATALOG.find((p) => p.key === params.portalKey);
        if (portal) domain = `.${portal.domainMatch}`;
      }
      const matchedKey = isAllowedPortalDomain(domain);
      if (!matchedKey) continue; // Strictly ignore non-job-portal domains!

      const sameSite = normalizeSameSite(raw.sameSite);
      const secure = sameSite === 'None' ? true : Boolean(raw.secure);
      const expRaw =
        typeof raw.expires === 'number'
          ? raw.expires
          : typeof raw.expirationDate === 'number'
            ? raw.expirationDate
            : -1;
      const expires = Number.isFinite(expRaw) && expRaw > 0 ? Math.floor(expRaw) : -1;

      sanitizedCookies.push({
        name,
        value,
        domain,
        path: typeof raw.path === 'string' && raw.path.startsWith('/') ? raw.path : '/',
        expires,
        httpOnly: Boolean(raw.httpOnly),
        secure,
        sameSite,
      });
      touchedKeys.add(matchedKey);
    }
  }

  // 2. Raw "Cookie: a=b; c=d" header string paired with a specific portalKey
  if (typeof params.cookieHeader === 'string' && params.cookieHeader.trim() && params.portalKey) {
    const portal = PORTAL_LOGIN_CATALOG.find((p) => p.key === params.portalKey);
    if (portal) {
      const pairs = params.cookieHeader.replace(/^cookie:\s*/i, '').split(';');
      for (const pair of pairs.slice(0, 200)) {
        const idx = pair.indexOf('=');
        if (idx <= 0) continue;
        const name = pair.slice(0, idx).trim();
        const value = pair.slice(idx + 1).trim();
        if (!name || !value || name.length > 256 || value.length > 8192) continue;
        sanitizedCookies.push({
          name,
          value,
          domain: `.${portal.domainMatch}`,
          path: '/',
          expires: -1,
          httpOnly: false,
          secure: true,
          sameSite: 'Lax',
        });
        touchedKeys.add(portal.key);
      }
    }
  }

  const expandedSanitizedCookies = expandPortalAuthCookies(sanitizedCookies);
  const storageFile = getUserStorageStateFile(cleanEmail);
  if (expandedSanitizedCookies.length > 0) {
    if (ctx) {
      try {
        await ctx.addCookies(expandedSanitizedCookies);
      } catch {
        for (const c of expandedSanitizedCookies) {
          await ctx.addCookies([c]).catch(() => undefined);
        }
      }
    } else {
      // Serverless / Vercel mode: persist cookies directly to storage-state.json without Playwright
      const existing = readSavedStorageState(cleanEmail) || { cookies: [], origins: [] };
      const cookieMap = new Map<string, StoredCookie>();
      for (const c of existing.cookies || []) {
        if (c?.name && c?.domain) {
          cookieMap.set(`${c.domain.toLowerCase()}|${c.path || '/'}|${c.name}`, c);
        }
      }
      for (const c of expandedSanitizedCookies) {
        cookieMap.set(`${c.domain.toLowerCase()}|${c.path || '/'}|${c.name}`, c);
      }
      fs.writeFileSync(
        storageFile,
        JSON.stringify({ cookies: Array.from(cookieMap.values()), origins: existing.origins || [] }),
        { mode: 0o600 }
      );
    }
  }

  // 3. Merge allowlisted SPA localStorage origins (for Apna, Naukri, Shine, etc.)
  let importedOrigins = 0;
  if (Array.isArray(params.origins) && params.origins.length > 0) {
    const existing = readSavedStorageState(cleanEmail) || { cookies: [], origins: [] };
    const originMap = new Map<string, Array<{ name: string; value: string }>>();
    for (const o of existing.origins || []) {
      if (o.origin && Array.isArray(o.localStorage)) {
        originMap.set(o.origin, o.localStorage);
      }
    }

    for (const o of params.origins.slice(0, 20)) {
      if (!o || typeof o.origin !== 'string' || !Array.isArray(o.localStorage)) continue;
      let host = '';
      try {
        host = new URL(o.origin).hostname;
      } catch {
        continue;
      }
      const matchedKey = isAllowedPortalDomain(host);
      if (!matchedKey) continue;

      const cleanItems = o.localStorage
        .filter((it) => it && typeof it.name === 'string' && typeof it.value === 'string' && it.name.length <= 256 && it.value.length <= 16384)
        .slice(0, 150);
      if (cleanItems.length === 0) continue;

      const prev = originMap.get(o.origin) || [];
      const merged = new Map<string, string>();
      for (const item of prev) merged.set(item.name, item.value);
      for (const item of cleanItems) merged.set(item.name, item.value);
      originMap.set(
        o.origin,
        Array.from(merged.entries()).map(([name, value]) => ({ name, value }))
      );
      touchedKeys.add(matchedKey);
      importedOrigins += 1;
    }

    if (importedOrigins > 0) {
      const mergedOrigins = Array.from(originMap.entries()).map(([origin, localStorage]) => ({
        origin,
        localStorage,
      }));
      const currentCookies = ctx ? await ctx.cookies() : (readSavedStorageState(cleanEmail)?.cookies || []);
      fs.writeFileSync(
        storageFile,
        JSON.stringify({ cookies: currentCookies, origins: mergedOrigins }),
        { mode: 0o600 }
      );
      if (ctx) {
        await restoreSavedOriginsIfMissing(ctx, cleanEmail);
      }
    }
  }

  if (ctx) {
    await persistStorageStateSnapshot(ctx, cleanEmail);
  }
  let portals = await getConnectedPortalSessions(cleanEmail);

  const connectedKeys: PortalLoginKey[] = [];
  for (const key of touchedKeys) {
    const match = portals.find((p) => p.key === key);
    if (match?.connected) {
      connectedKeys.push(key);
      if (cleanEmail && !match.syncedAccountEmail) {
        saveSyncedPortalProfile(
          key,
          {
            accountName: match.syncedAccountName,
            accountEmail: cleanEmail,
            headline: match.syncedHeadline,
            syncedAt: new Date().toISOString(),
          },
          cleanEmail
        );
      }
    }
  }

  if (connectedKeys.length > 0) {
    portals = await getConnectedPortalSessions(cleanEmail);
  }

  return {
    importedCount: sanitizedCookies.length,
    importedOrigins,
    connectedKeys,
    portals,
  };
}

export async function clearPersistentPortalCookies(
  portalKey?: PortalLoginKey,
  accountEmail?: string
): Promise<{ cleared: boolean }> {
  const cleanEmail = normalizeAccountEmail(accountEmail) || undefined;
  try {
    const ctx = await getPersistentBrowserContext(cleanEmail);
    const saved = readSavedStorageState(cleanEmail);
    const storageFile = getUserStorageStateFile(cleanEmail);
    if (!portalKey) {
      await ctx.clearCookies();
      clearSyncedPortalProfiles(undefined, cleanEmail);
      try {
        if (fs.existsSync(storageFile)) fs.unlinkSync(storageFile);
      } catch {
        // ignore
      }
      return { cleared: true };
    }
    const portal = PORTAL_LOGIN_CATALOG.find((p) => p.key === portalKey);
    if (!portal) return { cleared: false };
    clearSyncedPortalProfiles(portalKey, cleanEmail);
    const existing = await ctx.cookies();
    const keepCookies = existing.filter((c) => {
      const dom = (c.domain || '').toLowerCase().replace(/^\./, '');
      return !(dom === portal.domainMatch || dom.endsWith(`.${portal.domainMatch}`));
    });
    await ctx.clearCookies();
    if (keepCookies.length > 0) {
      await ctx.addCookies(keepCookies);
    }
    if (saved) {
      const keepOrigins = (saved.origins || []).filter((o) => {
        try {
          const host = new URL(o.origin).hostname.toLowerCase();
          return !(host === portal.domainMatch || host.endsWith(`.${portal.domainMatch}`));
        } catch {
          return true;
        }
      });
      fs.writeFileSync(
        storageFile,
        JSON.stringify({ cookies: keepCookies, origins: keepOrigins }),
        { mode: 0o600 }
      );
    }
    return { cleared: true };
  } catch {
    return { cleared: false };
  }
}

function cleanupStaleSessions() {
  const now = Date.now();
  for (const [id, session] of sessions.entries()) {
    if (now - session.updatedAt > SESSION_TTL_MS) {
      void closeAgentSession(id).catch(() => undefined);
    }
  }
}

function toSnapshot(session: InternalAgentSession): AgentSessionSnapshot {
  return {
    sessionId: session.sessionId,
    mode: session.mode,
    status: session.status,
    persistentProfile: true,
    goal: session.goal,
    jobId: session.job?.id,
    jobTitle: session.job?.title,
    company: session.job?.company,
    currentUrl: session.currentUrl,
    pageTitle: session.pageTitle,
    screenshotDataUrl: session.screenshotDataUrl,
    viewport: VIEWPORT,
    stepCount: session.stepCount,
    maxSteps: session.maxSteps,
    steps: session.steps.slice(-30),
    discoveredEmail: session.discoveredEmail,
    discoveredPhone: session.discoveredPhone,
    filledFields: session.filledFields.slice(-20),
    cvAttached: session.cvAttached,
    autoApproveSubmit: session.autoApproveSubmit,
    pendingAction: session.pendingAction,
    finalSummary: session.finalSummary,
    errorMessage: session.errorMessage,
    updatedAt: session.updatedAt,
  };
}

function appendStep(
  session: InternalAgentSession,
  entry: Omit<AgentStepLog, 'id' | 'step' | 'timestamp'>
) {
  session.stepCount += 1;
  session.steps.push({
    id: crypto.randomUUID(),
    step: session.stepCount,
    timestamp: new Date().toISOString(),
    ...entry,
  });
  session.updatedAt = Date.now();
}

async function capturePageState(session: InternalAgentSession): Promise<{
  url: string;
  title: string;
  visibleText: string;
  elements: DomInteractiveElement[];
  screenshotBase64: string;
  hasCaptchaIframe: boolean;
  hasAppliedDisabledButton: boolean;
}> {
  const page = session.page;
  if (session.forceAborted || page.isClosed()) {
    return {
      url: session.currentUrl,
      title: session.pageTitle,
      visibleText: '',
      elements: [],
      screenshotBase64: '',
      hasCaptchaIframe: false,
      hasAppliedDisabledButton: false,
    };
  }

  await page.waitForLoadState('domcontentloaded', { timeout: 3500 }).catch(() => undefined);

  const url = page.url() || session.currentUrl;
  const title = await page.title().catch(() => '');

  const [domData, screenshotBuf] = await Promise.all([
    page
      .evaluate(() => {
        const selector =
          'a, button, input, textarea, select, label, [role="button"], [role="link"], [role="combobox"], [role="radio"], [role="checkbox"], [role="option"], [role="listbox"], [role="tab"], [contenteditable="true"]';
        const nodes = Array.from(document.querySelectorAll(selector));

        document.querySelectorAll('[data-cadence-agent-id]').forEach((el) => {
          el.removeAttribute('data-cadence-agent-id');
        });

        // Detect active visible modals/dialogs/drawers so questionnaire & walk-in controls always come FIRST
        const modalCandidates = Array.from(
          document.querySelectorAll(
            '[role="dialog"], [aria-modal="true"], [class*="modal" i], [class*="drawer" i], [class*="sheet" i], [class*="popup" i], [class*="dialog" i]'
          )
        );
        const visibleModals = modalCandidates.filter((m) => {
          const st = window.getComputedStyle(m as HTMLElement);
          if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
          const r = (m as HTMLElement).getBoundingClientRect();
          return r.width >= 160 && r.height >= 90 && r.bottom > 0 && r.top < window.innerHeight;
        });

        let hasAppliedDisabledButton = false;

        type Candidate = {
          priority: number;
          inModal: boolean;
          el: HTMLElement;
          data: Omit<DomInteractiveElement, 'index'>;
        };
        const candidates: Candidate[] = [];

        for (const el of nodes) {
          const htmlEl = el as HTMLElement;
          const inputEl = el as HTMLInputElement;
          const style = window.getComputedStyle(htmlEl);
          const rect = htmlEl.getBoundingClientRect();
          const isFileInput = htmlEl.tagName === 'INPUT' && inputEl.type === 'file';

          if (!isFileInput) {
            if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
              continue;
            }
            if (rect.width < 6 || rect.height < 6) continue;
            if (rect.bottom < -120 || rect.top > window.innerHeight + 800) continue;
          }

          if (inputEl.disabled || htmlEl.getAttribute('aria-disabled') === 'true') {
            const disabledTxt = (htmlEl.innerText || htmlEl.textContent || '').replace(/\s+/g, ' ').trim();
            if (/^\s*(applied|already applied|application submitted)\s*$/i.test(disabledTxt)) {
              hasAppliedDisabledButton = true;
            }
            continue;
          }

          // Keep <label> only when it acts as a clickable chip/radio/checkbox option (avoid noise)
          if (htmlEl.tagName === 'LABEL') {
            const hasClickableChild = Boolean(htmlEl.querySelector('button, a'));
            if (hasClickableChild) continue;
            const hasCheckable = Boolean(htmlEl.querySelector('input[type="radio"], input[type="checkbox"]'));
            const forId = htmlEl.getAttribute('for');
            const targetInput = forId ? document.getElementById(forId) : null;
            const targetIsCheckable =
              targetInput instanceof HTMLInputElement &&
              (targetInput.type === 'radio' || targetInput.type === 'checkbox');
            const isPointer = style.cursor === 'pointer';
            const txt = (htmlEl.innerText || htmlEl.textContent || '').trim();
            if (!txt || txt.length > 90) continue;
            if (!hasCheckable && !targetIsCheckable && !isPointer) continue;
          }

          let label = '';
          if (inputEl.id) {
            const lbl = document.querySelector(`label[for="${CSS.escape(inputEl.id)}"]`);
            if (lbl) label = (lbl.textContent || '').replace(/\s+/g, ' ').trim();
          }
          if (!label) {
            const parentLbl = htmlEl.closest('label');
            if (parentLbl) label = (parentLbl.textContent || '').replace(/\s+/g, ' ').trim();
          }
          if (!label) {
            label = htmlEl.getAttribute('aria-label') || htmlEl.getAttribute('title') || '';
          }

          const rawText = (htmlEl.innerText || htmlEl.textContent || inputEl.value || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 120);

          const inputType = htmlEl.tagName === 'INPUT' ? (inputEl.type || 'text').toLowerCase() : '';
          const role = (htmlEl.getAttribute('role') || '').toLowerCase();
          const safeValue =
            inputType === 'password'
              ? inputEl.value
                ? '••••••'
                : ''
              : (inputEl.value || '').slice(0, 100);

          let options: string[] | undefined;
          if (htmlEl.tagName === 'SELECT') {
            const sel = htmlEl as HTMLSelectElement;
            options = Array.from(sel.options)
              .map((opt) => (opt.text || opt.value || '').replace(/\s+/g, ' ').trim())
              .filter(Boolean)
              .slice(0, 15);
          }

          const checked =
            inputType === 'checkbox' || inputType === 'radio'
              ? Boolean(inputEl.checked)
              : role === 'checkbox' || role === 'radio'
                ? htmlEl.getAttribute('aria-checked') === 'true'
                : undefined;

          const inModal = visibleModals.some((m) => m.contains(htmlEl));
          const inNavOrFooter = Boolean(htmlEl.closest('header, nav, footer'));
          const isFormControl =
            htmlEl.tagName === 'INPUT' ||
            htmlEl.tagName === 'TEXTAREA' ||
            htmlEl.tagName === 'SELECT' ||
            htmlEl.tagName === 'LABEL' ||
            role === 'radio' ||
            role === 'checkbox' ||
            role === 'option' ||
            role === 'combobox' ||
            role === 'listbox';
          const isPrimaryAction =
            (htmlEl.tagName === 'BUTTON' || role === 'button' || htmlEl.tagName === 'A') &&
            /\b(apply|walk[\s-]?in|interview|book|slot|schedule|continue|next|submit|confirm|proceed|resume|upload|google|save|done|skip|yes|no)\b/i.test(
              `${rawText} ${label}`
            );

          let priority = 2;
          if (inModal) {
            priority = 0;
          } else if ((isFormControl || isPrimaryAction) && !inNavOrFooter) {
            priority = 1;
          } else if (inNavOrFooter) {
            priority = 3;
          }

          candidates.push({
            priority,
            inModal,
            el: htmlEl,
            data: {
              tag: htmlEl.tagName.toLowerCase(),
              type: inputType,
              role,
              text: rawText,
              label: label.slice(0, 100),
              placeholder: (inputEl.placeholder || '').slice(0, 100),
              name: (inputEl.name || inputEl.id || '').slice(0, 80),
              href: (htmlEl.getAttribute('href') || '').slice(0, 240),
              value: safeValue,
              required: Boolean(inputEl.required || htmlEl.getAttribute('aria-required') === 'true'),
              checked,
              inModal: inModal || undefined,
              inNavOrFooter: inNavOrFooter || undefined,
              options,
              coords:
                rect.width > 0 && rect.height > 0
                  ? {
                      cx: Math.round(rect.left + rect.width / 2),
                      cy: Math.round(rect.top + rect.height / 2),
                      w: Math.round(rect.width),
                      h: Math.round(rect.height),
                    }
                  : undefined,
            },
          });
        }

        // Sort modal controls first, then main form/apply CTAs, then other links, then nav/footer last
        candidates.sort((a, b) => a.priority - b.priority);

        const elements: DomInteractiveElement[] = [];
        const capped = candidates.slice(0, 90);
        for (let idx = 0; idx < capped.length; idx++) {
          capped[idx].el.setAttribute('data-cadence-agent-id', String(idx));
          elements.push({ index: idx, ...capped[idx].data });
        }

        const modalText = visibleModals
          .map((m) => ((m as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .join(' | ')
          .slice(0, 2200);

        const bodyText = (document.body?.innerText || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 4500);

        const visibleText = modalText
          ? `[ACTIVE MODAL]: ${modalText}\n\n[PAGE]: ${bodyText.slice(0, 2500)}`
          : bodyText;

        const hasCaptchaIframe = Boolean(
          document.querySelector(
            'iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="turnstile" i], iframe[title*="captcha" i]'
          )
        );

        return { visibleText, elements, hasCaptchaIframe, hasAppliedDisabledButton };
      })
      .catch(() => ({
        visibleText: '',
        elements: [] as DomInteractiveElement[],
        hasCaptchaIframe: false,
        hasAppliedDisabledButton: false,
      })),
    page.screenshot({ type: 'jpeg', quality: 55, fullPage: false }).catch(() => Buffer.alloc(0)),
  ]);

  let screenshotBase64 = screenshotBuf.length > 0 ? screenshotBuf.toString('base64') : '';
  if (screenshotBuf.length < 1800) {
    await page.waitForTimeout(550).catch(() => undefined);
    const retryBuf = await page
      .screenshot({ type: 'jpeg', quality: 60, fullPage: false })
      .catch(() => Buffer.alloc(0));
    if (retryBuf.length > screenshotBuf.length) {
      screenshotBase64 = retryBuf.toString('base64');
    }
  }

  session.currentUrl = url;
  session.pageTitle = title;
  if (screenshotBase64) {
    session.screenshotDataUrl = `data:image/jpeg;base64,${screenshotBase64}`;
  }
  session.updatedAt = Date.now();

  if (domData.visibleText) {
    const contacts = extractContactsFromHtmlOrText({ text: domData.visibleText });
    if (contacts.emails.length > 0 && !session.discoveredEmail) {
      const classified = classifyAndRankCompanyEmails({
        emails: contacts.emails,
        companyName: session.job?.company || '',
        companyWebsiteUrl: url,
        scrapedFromOfficialWebsite: false,
      });
      if (classified.bestEmail) {
        session.discoveredEmail = classified.bestEmail;
      }
    }
    if (contacts.phones.length > 0 && !session.discoveredPhone) {
      session.discoveredPhone = contacts.phones[0];
    }
  }

  return {
    url,
    title,
    visibleText: domData.visibleText,
    elements: domData.elements,
    screenshotBase64,
    hasCaptchaIframe: Boolean(domData.hasCaptchaIframe),
    hasAppliedDisabledButton: Boolean(domData.hasAppliedDisabledButton),
  };
}

/**
 * TURBO SINGLE-PASS FORM FILLER:
 * Fills ALL standard visible candidate fields + attaches Tailored CV PDF in one fast <350ms batch
 * instead of wasting 5-6 slow sequential LLM round-trips!
 */
async function runTurboBatchFormFill(
  session: InternalAgentSession,
  elements: DomInteractiveElement[]
): Promise<{ filledCount: number; attachedCvNow: boolean }> {
  if (session.mode !== 'job_apply' || session.forceAborted) {
    return { filledCount: 0, attachedCvNow: false };
  }

  const profile = session.profile || {};
  const pkg = session.tailoredPackage;
  const candidateName = pkg?.cv?.fullName || profile.fullName || '';
  const candidateEmail = profile.email || '';
  const candidatePhone = (profile.phone || '').replace(/[^\d+]/g, '');
  const candidateLocation = profile.location || 'Kolkata, West Bengal, India';
  const candidateLinkedin = profile.linkedinUrl || '';
  const coverLetterText = pkg?.coverLetter
    ? [pkg.coverLetter.salutation, pkg.coverLetter.opening, ...pkg.coverLetter.bodyParagraphs, pkg.coverLetter.closing]
        .filter(Boolean)
        .join('\n\n')
    : profile.summary || '';

  let filledCount = 0;
  let attachedCvNow = false;
  const filledSummary: string[] = [];

  // 1. Attach CV PDF immediately if a file input exists on screen
  if (session.cvFilePath && !session.cvAttached) {
    const fileEl = elements.find((el) => el.tag === 'input' && el.type === 'file');
    if (fileEl) {
      try {
        const loc = session.page.locator(`[data-cadence-agent-id="${fileEl.index}"]`).first();
        await loc.setInputFiles(session.cvFilePath, { timeout: 4000 });
        session.cvAttached = true;
        attachedCvNow = true;
        filledSummary.push(`CV PDF (${path.basename(session.cvFilePath)})`);
      } catch {
        // ignore if hidden/custom uploader
      }
    }
  }

  // 2. Batch-fill every matching empty text/email/tel/textarea field in milliseconds
  for (const el of elements) {
    if (session.stopRequested || session.forceAborted) break;
    if (el.tag !== 'input' && el.tag !== 'textarea') continue;
    if (['hidden', 'file', 'submit', 'button', 'checkbox', 'radio', 'password', 'search'].includes(el.type)) {
      continue;
    }
    if (el.value.trim().length > 0) continue;

    const meta = `${el.label} ${el.placeholder} ${el.name}`.toLowerCase();
    // Skip search bars so we never accidentally fill a portal's top search bar!
    if (/\b(search|keyword|find jobs|job title|skills,?\s*designations)\b/.test(meta)) continue;

    let valueToFill = '';
    let fieldLabel = el.label || el.placeholder || el.name || `Field #${el.index}`;

    if (/\b(first\s*name)\b/.test(meta) && candidateName) {
      valueToFill = candidateName.split(' ')[0];
      fieldLabel = 'First Name';
    } else if (/\b(last\s*name|surname)\b/.test(meta) && candidateName.includes(' ')) {
      valueToFill = candidateName.split(' ').slice(1).join(' ');
      fieldLabel = 'Last Name';
    } else if (/\b(full\s*name|your\s*name|candidate\s*name|applicant\s*name)\b/.test(meta) && candidateName) {
      valueToFill = candidateName;
      fieldLabel = 'Full Name';
    } else if ((el.type === 'email' || /\bemail\b/.test(meta)) && candidateEmail) {
      valueToFill = candidateEmail;
      fieldLabel = 'Email';
    } else if ((el.type === 'tel' || /\b(phone|mobile|contact number|whatsapp)\b/.test(meta)) && candidatePhone) {
      valueToFill = candidatePhone;
      fieldLabel = 'Phone';
    } else if (/\b(city|current\s*location|location|address)\b/.test(meta) && candidateLocation) {
      valueToFill = candidateLocation;
      fieldLabel = 'Location';
    } else if (/\blinkedin\b/.test(meta) && candidateLinkedin) {
      valueToFill = candidateLinkedin;
      fieldLabel = 'LinkedIn';
    } else if (
      el.tag === 'textarea' &&
      /\b(cover\s*letter|why\s*should|message|about|summary|note|pitch)\b/.test(meta) &&
      coverLetterText
    ) {
      valueToFill = coverLetterText.slice(0, 1400);
      fieldLabel = 'Cover Letter';
    }

    if (!valueToFill) continue;

    try {
      const loc = session.page.locator(`[data-cadence-agent-id="${el.index}"]`).first();
      await loc.fill(valueToFill, { timeout: 2500 });
      filledCount += 1;
      filledSummary.push(fieldLabel);
      session.filledFields = [
        ...session.filledFields.filter((f) => f.label !== fieldLabel),
        { label: fieldLabel, value: valueToFill.slice(0, 140) },
      ];
    } catch {
      // skip non-editable field
    }
  }

  if (filledCount > 0 || attachedCvNow) {
    appendStep(session, {
      thought: `Turbo-filled ${filledSummary.join(', ')} in a single fast pass.`,
      actionType: 'turbo_fill',
      actionDetail: filledSummary.join(' · '),
      status: 'done',
    });
  }

  return { filledCount, attachedCvNow };
}

/**
 * STRICT NON-FALSE-POSITIVE BLOCKER CHECK:
 * Only pauses BEFORE the LLM when an ACTUAL visible OTP input field or active CAPTCHA challenge
 * is unmistakably blocking progress. Never triggers on marketing/footer text or when Apply/Questionnaire
 * controls are visible—the Multimodal LLM handles all Apply flows, Google SSO, and login decisions.
 */
function detectStrictBlockingWall(
  title: string,
  visibleText: string,
  elements: DomInteractiveElement[],
  hasCaptchaIframe: boolean
): { kind: 'otp_or_captcha' | 'transient_check' | 'bot_blocked'; message: string } | null {
  const headText = `${title} ${visibleText.slice(0, 900)}`.toLowerCase();

  // Hard Akamai / WAF / 403 "Access Denied" wall that blocks cloud datacenter browsers
  if (
    elements.length <= 5 &&
    (/\baccess denied\b/i.test(title) ||
      (/you don't have permission to access/i.test(headText) && /reference #/i.test(headText)) ||
      /\b403 forbidden\b/i.test(title))
  ) {
    return {
      kind: 'bot_blocked',
      message:
        'Portal firewall blocked cloud browser (Access Denied). Use the external link to apply in your Chrome browser, or proceed via HR email.',
    };
  }

  // Transient JS / Cloudflare browser check that often clears in 1-2 seconds without human action
  if (
    /\b(just a moment|checking your browser|please wait while we verify|verifying you are human)\b/i.test(headText) &&
    elements.length <= 6
  ) {
    return {
      kind: 'transient_check',
      message: 'Waiting briefly for automatic browser security check to complete...',
    };
  }

  // Real interactive CAPTCHA puzzle iframe with no obvious apply/questionnaire CTA
  const hasApplyOrQuestionnaireCta = elements.some(
    (el) =>
      (el.tag === 'button' || el.tag === 'a' || el.role === 'button') &&
      /\b(apply|walk[\s-]?in|book interview|schedule|next|continue|submit application)\b/i.test(
        `${el.text} ${el.label}`
      )
  );
  if (
    hasCaptchaIframe &&
    !hasApplyOrQuestionnaireCta &&
    /\b(captcha|solve the puzzle|select all images|verify you are human|i'm not a robot)\b/i.test(headText)
  ) {
    return {
      kind: 'otp_or_captcha',
      message:
        'Interactive CAPTCHA challenge detected. Complete it once on the live screen below, then click Resume.',
    };
  }

  // Actual visible OTP input field (explicit OTP input or 4-6 single-digit OTP boxes)
  const otpInputs = elements.filter(
    (el) =>
      el.tag === 'input' &&
      ['text', 'tel', 'number', ''].includes(el.type) &&
      /\b(otp|one[\s-]?time|verification[\s-]?code|enter[\s-]?code)\b/i.test(
        `${el.label} ${el.placeholder} ${el.name}`
      )
  );
  if (otpInputs.length > 0 && !hasApplyOrQuestionnaireCta) {
    return {
      kind: 'otp_or_captcha',
      message:
        'Portal is requesting Mobile/Email OTP verification. Type your OTP using Protected Input below, then click Resume (your login stays saved permanently once signed in).',
    };
  }

  return null;
}

function buildCompactDomPrompt(elements: DomInteractiveElement[]): string {
  return elements
    .map((el) => {
      const attrs = [
        el.inModal ? 'MODAL' : '',
        el.coords ? `@(${el.coords.cx},${el.coords.cy})` : '',
        el.type ? `type=${el.type}` : '',
        el.role ? `role=${el.role}` : '',
        el.label ? `label="${el.label}"` : '',
        el.placeholder ? `placeholder="${el.placeholder}"` : '',
        el.name ? `name="${el.name}"` : '',
        el.value ? `value="${el.value}"` : '',
        typeof el.checked === 'boolean' ? (el.checked ? 'CHECKED' : 'UNCHECKED') : '',
        el.required ? 'REQUIRED' : '',
        el.options && el.options.length > 0 ? `options=[${el.options.slice(0, 8).join(' | ')}]` : '',
        el.href ? `href="${el.href.slice(0, 100)}"` : '',
      ]
        .filter(Boolean)
        .join(' ');
      return `[${el.index}] <${el.tag}${attrs ? ' ' + attrs : ''}> ${el.text || ''}`.trim();
    })
    .join('\n');
}

function buildFullCandidateCvDossier(
  profile: Partial<CandidateProfile>,
  pkg?: TailoredPackage | null
): string {
  const cv = pkg?.cv;
  const fullName = cv?.fullName || profile.fullName || 'Candidate';
  const headline = cv?.headline || profile.headline || '';
  const location = profile.location || 'Kolkata, West Bengal, India';
  const skills = Array.from(
    new Set([...(cv?.skills || []), ...(profile.skills || [])].filter(Boolean))
  ).slice(0, 24);

  const expSource =
    cv?.experiences && cv.experiences.length > 0 ? cv.experiences : profile.experiences || [];
  const expList = expSource
    .slice(0, 5)
    .map(
      (e) =>
        `- ${e.role} at ${e.company} (${e.dates}${e.location ? `, ${e.location}` : ''}): ${(e.bullets || [])
          .slice(0, 2)
          .join(' ')}`
    )
    .join('\n');

  const eduSource =
    cv?.education && cv.education.length > 0 ? cv.education : profile.education || [];
  const eduList = eduSource
    .slice(0, 3)
    .map(
      (ed) =>
        `- ${ed.degree} — ${ed.institution} (${ed.dates})${ed.details ? ` | ${ed.details}` : ''}`
    )
    .join('\n');

  const projList =
    cv?.projects && cv.projects.length > 0
      ? cv.projects
          .slice(0, 3)
          .map((p) => `- ${p.name}: ${p.summary}`)
          .join('\n')
      : (profile.projects || [])
          .slice(0, 3)
          .map((p) => `- ${p.name}: ${p.description}`)
          .join('\n');

  const coverPitch = pkg?.coverLetter
    ? [pkg.coverLetter.opening, ...(pkg.coverLetter.bodyParagraphs || []).slice(0, 2)]
        .filter(Boolean)
        .join(' ')
        .slice(0, 650)
    : (cv?.summary || profile.summary || '').slice(0, 500);

  const hg = profile.hardGates;
  const prefLine = hg
    ? `Target Roles: ${(hg.targetRoles || []).join(', ') || headline} | Preferred Locations: ${(hg.preferredLocations || ['Kolkata']).join(', ')} | Work Modes: ${(hg.allowedWorkModes || ['Onsite', 'Hybrid', 'Remote']).join(', ')} | Expected Salary Floor: ${hg.minCompensation || 'Flexible / Market Standard'}`
    : `Preferred Location: Kolkata, West Bengal | Work Modes: Onsite, Hybrid, Remote`;

  return [
    `NAME: ${fullName} | HEADLINE: ${headline}`,
    `EMAIL: ${profile.email || ''} | PHONE: ${profile.phone || ''} | CITY: ${location}`,
    `AVAILABILITY: Immediate joiner (0-15 days notice) | LANGUAGES: English (Fluent), Hindi (Fluent)`,
    `PREFERENCES: ${prefLine}`,
    `SKILLS: ${skills.join(', ')}`,
    eduList ? `EDUCATION:\n${eduList}` : '',
    expList ? `EXPERIENCE:\n${expList}` : '',
    projList ? `PROJECTS:\n${projList}` : '',
    coverPitch ? `TAILORED PITCH: ${coverPitch}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

const PORTAL_CONFIRMATION_PATTERNS: Array<{ pattern: RegExp; label: string; strong?: boolean }> = [
  {
    pattern:
      /\b(applied successfully|successfully applied|your application is successfully sent|application is successfully sent|your application was sent|application was sent to|application has been submitted|application submitted|we have received your application)\b/i,
    label: 'Applied successfully',
    strong: true,
  },
  { pattern: /\b(application sent|thank you for applying|thanks for applying|application received)\b/i, label: 'Application submitted' },
  {
    pattern: /\b(you have already applied|already applied|applied \d+\s*(?:sec|min|hour|day|moment)s? ago|applied on\b)\b/i,
    label: 'Already applied',
    strong: true,
  },
  { pattern: /\b(interview booked|slot confirmed|walk-in scheduled|interview scheduled)\b/i, label: 'Interview slot confirmed', strong: true },
];

export function findPortalConfirmationEvidence(
  session: Pick<InternalAgentSession, 'steps'>,
  state: {
    url: string;
    title: string;
    visibleText: string;
    elements: DomInteractiveElement[];
    hasAppliedDisabledButton?: boolean;
  }
): { confirmed: boolean; evidence: string; reason: string } {
  const urlLower = (state.url || '').toLowerCase();
  const visible = (state.visibleText || '').trim();

  // Never confirm on a blank, error, or login page
  if (!urlLower || urlLower === 'about:blank' || visible.length < 25) {
    return {
      confirmed: false,
      evidence: '',
      reason: 'The portal screen is blank or did not finish loading — application was NOT confirmed.',
    };
  }

  // Check if an interactive login/sign-in form is currently blocking the page
  const hasPasswordField = state.elements.some((e) => e.tag === 'input' && e.type === 'password');
  if (hasPasswordField || /\/login\b|\/signin\b|accounts\.google\.com/i.test(urlLower)) {
    return {
      confirmed: false,
      evidence: '',
      reason: 'The portal is still on a sign-in screen — sign in once on the live screen so we can submit.',
    };
  }

  const matched = PORTAL_CONFIRMATION_PATTERNS.find((p) => p.pattern.test(visible));
  const hasRealSubmissionClick = session.steps.some(
    (s) =>
      s.status === 'done' &&
      ['click', 'click_coordinates', 'approved_submit', 'upload_cv', 'human_click'].includes(s.actionType)
  );
  const hostLabel = (() => {
    try {
      return new URL(state.url).hostname;
    } catch {
      return 'portal';
    }
  })();

  // Unambiguous strong confirmation banner/modal (e.g. Apna "Applied successfully / Your application is successfully sent to HR")
  // must NEVER be blocked by background/secondary modal buttons like "Explore best match jobs"
  if (matched?.strong) {
    return {
      confirmed: true,
      evidence: `Confirmed on ${hostLabel}: "${matched.label}"`,
      reason: '',
    };
  }

  // Disabled or active "Applied" status button on screen after clicking Apply/Submit
  const hasAppliedStatusButton =
    hasRealSubmissionClick &&
    (Boolean(state.hasAppliedDisabledButton) ||
      state.elements.some((e) => /^\s*applied\s*$/i.test(`${e.text} ${e.label}`.trim())));
  if (hasAppliedStatusButton) {
    return {
      confirmed: true,
      evidence: `Confirmed on ${hostLabel}: status changed to "Applied"`,
      reason: '',
    };
  }

  // Check if a primary unsubmitted modal form button ("Submit application", "Next", "Review") is still open
  const hasOpenModalSubmitOrNext = state.elements.some(
    (e) =>
      e.inModal &&
      /\b(submit application|send application|next|review|confirm apply)\b/i.test(
        `${e.text} ${e.label} ${e.value}`
      )
  );
  if (hasOpenModalSubmitOrNext) {
    return {
      confirmed: false,
      evidence: '',
      reason: 'An application form step (Next / Submit Application) is still open and not yet submitted.',
    };
  }

  // For newly submitted applications with secondary confirmation patterns, require BOTH a real click AND confirmation text
  if (matched && hasRealSubmissionClick) {
    return {
      confirmed: true,
      evidence: `Confirmed on ${hostLabel}: "${matched.label}"`,
      reason: '',
    };
  }

  return {
    confirmed: false,
    evidence: '',
    reason: hasRealSubmissionClick
      ? 'Could not detect a final "Application Sent / Applied" confirmation on the portal yet.'
      : 'No Apply or Submit action has been completed on this portal yet.',
  };
}

function detectSuspiciousOrClosedJobWall(
  title: string,
  visibleText: string,
  elements: DomInteractiveElement[]
): { kind: 'suspicion' | 'closed'; message: string } | null {
  const modalHead = visibleText.slice(0, 1200).toLowerCase();
  const fullLower = `${title} ${visibleText}`.toLowerCase();
  const modalButtonsText = elements
    .filter((e) => e.inModal)
    .map((e) => `${e.text} ${e.label}`.toLowerCase())
    .join(' ');

  // Screenshot 2 pattern: LinkedIn "Job search safety reminder — Report suspicious jobs"
  if (
    /job search safety reminder/i.test(modalHead) ||
    /report suspicious jobs/i.test(modalHead) ||
    (/suspicious job/i.test(modalHead) && /continue applying|review job post/i.test(`${modalHead} ${modalButtonsText}`)) ||
    /\b(this job has been reported|flagged as suspicious|scam warning|fraudulent job|suspicion notice|suspension notice)\b/i.test(fullLower)
  ) {
    return {
      kind: 'suspicion',
      message:
        'SKIP_SUSPICION_NOTICE: Portal displayed a safety/suspicion warning ("Report suspicious jobs") — automatically skipped.',
    };
  }

  if (
    /\b(no longer accepting applications|this job is no longer available|job has expired|posting has expired|this job is closed|applications are closed)\b/i.test(
      fullLower
    )
  ) {
    return {
      kind: 'closed',
      message: 'SKIP_SUSPICION_NOTICE: Job posting is closed or no longer accepting applications — skipped automatically.',
    };
  }

  return null;
}

function getElementActionSignature(el: DomInteractiveElement): string {
  return `${el.tag}:${(el.text || el.label || el.name || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 60)}`;
}

function pickScreeningFieldValue(
  el: DomInteractiveElement,
  profile: Partial<CandidateProfile>,
  visibleText: string
): string | null {
  const meta = `${el.label} ${el.placeholder} ${el.name}`.toLowerCase();
  const candidateYears = computeCandidateExperienceYears(profile);
  const roundedYears = String(candidateYears >= 1 ? Math.round(candidateYears) : candidateYears > 0 ? 1 : 0);

  if (/\b(year|yrs|experience|how long|months)\b/.test(meta) && el.tag !== 'textarea') {
    if (/month/i.test(meta)) {
      return String(Math.max(0, Math.round(candidateYears * 12)));
    }
    return roundedYears;
  }
  if (/\b(notice\s*period|days\s*to\s*join|joining)\b/.test(meta)) {
    return '0';
  }
  if (/\b(ctc|salary|compensation|pay|stipend|expected|current\s*salary)\b/.test(meta)) {
    const isMonthly = /\b(month|per\s*month|monthly|p\.?m\.?)\b/i.test(`${meta} ${visibleText.slice(0, 600)}`);
    return isMonthly ? '22000' : '264000';
  }
  if (/\b(city|location|current\s*city|reside)\b/.test(meta)) {
    return (profile.location || 'Kolkata').split(',')[0].trim();
  }
  if (/\b(phone|mobile|whatsapp|contact)\b/.test(meta) && profile.phone) {
    return profile.phone.replace(/[^\d+]/g, '');
  }
  if (/\b(email|mail)\b/.test(meta) && profile.email) {
    return profile.email;
  }
  if (/\b(linkedin)\b/.test(meta) && profile.linkedinUrl) {
    return profile.linkedinUrl;
  }
  if (/\b(cgpa|gpa|percentage|marks|score)\b/.test(meta)) {
    return '75';
  }
  return null;
}

function pickSelectOptionForQuestion(el: DomInteractiveElement, profile: Partial<CandidateProfile>): string | null {
  const opts = (el.options || []).filter(
    (o) => o && !/^(select|choose|--|please select)/i.test(o.trim())
  );
  if (opts.length === 0) return null;

  const meta = `${el.label} ${el.name}`.toLowerCase();
  if (/\b(visa|sponsor|criminal|convicted|disabled)\b/.test(meta)) {
    const noOpt = opts.find((o) => /^no\b/i.test(o.trim()));
    if (noOpt) return noOpt;
  }
  const yesOpt = opts.find((o) => /^yes\b/i.test(o.trim()));
  if (yesOpt && /\b(comfortable|relocate|commute|english|hindi|bengali|bachelor|graduate|degree|available|immediately|work|willing|legally|authorized|proficiency|fluent)\b/.test(meta)) {
    return yesOpt;
  }
  if (/\b(experience|year)\b/.test(meta)) {
    const candidateYears = computeCandidateExperienceYears(profile);
    const numMatch = opts.find((o) => {
      const m = o.match(/(\d+)/);
      return m && Number(m[1]) <= Math.max(1, Math.ceil(candidateYears));
    });
    if (numMatch) return numMatch;
  }
  return opts[0];
}

export function matchPrimaryApplyCta(
  elements: DomInteractiveElement[],
  clickedElementSignatures?: Set<string>
): DomInteractiveElement | undefined {
  const isClickableCta = (el: DomInteractiveElement): boolean =>
    el.tag === 'button' || el.tag === 'a' || el.role === 'button';

  const isExcludedText = (combined: string): boolean =>
    /\b(post a job|filter|job alert|save|saved|share|report|premium|reactivate|continue applying|review job post|people clicked apply|apply tips|apply faster|sign in to apply|log in to apply)\b/.test(
      combined
    );

  // Pass 1: Explicit Easy Apply / Quick Apply / 1-Click Apply outside nav/footer
  const easyMatch = elements.find((el) => {
    if (!isClickableCta(el) || el.inNavOrFooter) return false;
    if (clickedElementSignatures?.has(getElementActionSignature(el))) return false;
    const rawTxt = el.text.replace(/\s+/g, ' ').trim().toLowerCase();
    const rawLbl = el.label.replace(/\s+/g, ' ').trim().toLowerCase();
    const combined = `${rawTxt} ${rawLbl}`.trim();
    if (!combined || isExcludedText(combined)) return false;
    return /\b(easy apply|quick apply|1-click apply|apply with linkedin|one[\s-]?click apply)\b/.test(combined);
  });
  if (easyMatch) return easyMatch;

  // Pass 2: Primary Apply button/link (checks el.text independently so long aria-label on LinkedIn e.g. "Apply to Marketing Manager ... (opens in a new tab)" NEVER blocks clicking "Apply"!)
  const directApplyMatch = elements.find((el) => {
    if (!isClickableCta(el) || el.inNavOrFooter) return false;
    if (clickedElementSignatures?.has(getElementActionSignature(el))) return false;
    const rawTxt = el.text.replace(/\s+/g, ' ').trim().toLowerCase();
    const rawLbl = el.label.replace(/\s+/g, ' ').trim().toLowerCase();
    const combined = `${rawTxt} ${rawLbl}`.trim();
    if (!combined || isExcludedText(combined)) return false;

    const textMatches =
      rawTxt.length <= 44 &&
      (/^(apply|apply now|apply for job|apply for walk-in|apply on company site|apply on company website|apply externally|book interview|schedule interview|send application)(\s*[↗→]*)?$/.test(
        rawTxt
      ) ||
        /\b(apply now|apply for job|apply on company site|apply for walk-in|book interview|schedule interview)\b/.test(
          rawTxt
        ));

    const labelMatches =
      rawLbl.length <= 160 &&
      (/^(apply|apply now|apply to\b|apply for\b|apply on company|book interview|schedule interview)/.test(rawLbl) ||
        /\b(apply now|apply on company site|apply for this job)\b/.test(rawLbl));

    return textMatches || labelMatches;
  });
  if (directApplyMatch) return directApplyMatch;

  // Pass 3: Fallback button/role="button" starting with "apply" (outside nav/footer)
  return elements.find((el) => {
    if ((el.tag !== 'button' && el.role !== 'button') || el.inNavOrFooter) return false;
    if (clickedElementSignatures?.has(getElementActionSignature(el))) return false;
    const rawTxt = el.text.replace(/\s+/g, ' ').trim().toLowerCase();
    const combined = `${rawTxt} ${el.label.toLowerCase()}`.trim();
    if (!rawTxt || rawTxt.length > 36 || isExcludedText(combined)) return false;
    return /^apply\b/.test(rawTxt);
  });
}

function collectUnansweredCustomFields(elements: DomInteractiveElement[]): AgentMissingField[] {
  const missing: AgentMissingField[] = [];
  const seenLabels = new Set<string>();

  for (const el of elements) {
    if (el.inNavOrFooter) continue;
    const isInput =
      (el.tag === 'input' || el.tag === 'textarea') &&
      !['hidden', 'file', 'submit', 'button', 'checkbox', 'radio', 'password', 'search'].includes(el.type);
    const isSelect = el.tag === 'select';
    if (!isInput && !isSelect) continue;

    const meta = `${el.label} ${el.placeholder} ${el.name}`.toLowerCase();
    if (/\b(search|keyword|find jobs|skills,?\s*designations)\b/.test(meta)) continue;

    const valTrim = (el.value || '').trim();
    const unfilledSelect = isSelect && (!valTrim || /^(select|choose|--|please)/i.test(valTrim));
    const unfilledInput = isInput && !valTrim;
    if (!unfilledSelect && !unfilledInput) continue;

    // Prioritize modal fields or required fields or non-empty labeled fields inside application area
    if (!el.inModal && !el.required && !el.label && !el.placeholder) continue;

    const cleanLabel = (el.label || el.placeholder || el.name || `Question #${el.index}`).replace(/\s+/g, ' ').trim();
    const dedupKey = cleanLabel.toLowerCase();
    if (seenLabels.has(dedupKey)) continue;
    seenLabels.add(dedupKey);

    missing.push({
      index: el.index,
      label: cleanLabel.slice(0, 120),
      tag: el.tag,
      type: el.type || el.tag,
      required: el.required || undefined,
      options: el.options && el.options.length > 0 ? el.options.slice(0, 12) : undefined,
      currentValue: valTrim || undefined,
    });
    if (missing.length >= 8) break;
  }

  return missing;
}

function deterministicFastAction(
  session: InternalAgentSession,
  state: { url: string; title: string; visibleText: string; elements: DomInteractiveElement[] },
  learnedActions: LearnedBrowserAction[]
): PlannedBrowserAction | null {
  const check = findPortalConfirmationEvidence(session, state);
  if (check.confirmed) {
    return {
      thought: `Verified real portal confirmation: ${check.evidence}.`,
      action: 'done',
      summary: check.evidence,
    };
  }

  // 1. Dismiss cookie consent / mobile-app banners cleanly
  const bannerBtn = state.elements.find((el) => {
    if (el.tag !== 'button' && el.tag !== 'a' && el.role !== 'button') return false;
    if (session.clickedElementSignatures.has(getElementActionSignature(el))) return false;
    const t = `${el.text} ${el.label}`.toLowerCase().trim();
    return /^(accept all( cookies)?|accept cookies|got it|continue on web|not now|allow all|agree & continue)$/.test(t);
  });
  if (bannerBtn) {
    return {
      thought: `Dismissing portal banner "${bannerBtn.text || bannerBtn.label}".`,
      action: 'click',
      elementIndex: bannerBtn.index,
    };
  }

  // 2. If on a login gate with Google SSO available, auto-click "Continue with Google"
  const googleSsoBtn = state.elements.find((el) => {
    if (el.tag !== 'button' && el.tag !== 'a' && el.role !== 'button') return false;
    if (session.clickedElementSignatures.has(getElementActionSignature(el))) return false;
    const t = `${el.text} ${el.label}`.toLowerCase();
    return /\b(continue with google|sign in with google|login with google)\b/.test(t);
  });
  const looksLikeLoginScreen =
    state.elements.some((el) => el.tag === 'input' && el.type === 'password') ||
    /\/login\b|\/signin\b|\/uas\/login/i.test(state.url);
  if (googleSsoBtn && looksLikeLoginScreen) {
    return {
      thought: 'Clicking "Continue with Google" automatically using your connected Google session.',
      action: 'click',
      elementIndex: googleSsoBtn.index,
    };
  }

  if (session.mode !== 'job_apply') return null;

  const profile = session.profile || {};

  // 3. Deterministic Screening Questionnaire Batch (inside open modal/drawer OR non-modal application form)
  const modalActions: SinglePlannedAction[] = [];
  for (const el of state.elements) {
    if (el.inNavOrFooter) continue;
    if (!el.inModal && el.tag !== 'select' && !el.required) continue;
    if (modalActions.length >= 6) break;

    if ((el.tag === 'input' || el.tag === 'textarea') && !['hidden', 'file', 'submit', 'button', 'checkbox', 'radio', 'password', 'search'].includes(el.type)) {
      if (!el.value.trim()) {
        const val = pickScreeningFieldValue(el, profile, state.visibleText);
        if (val !== null && val !== '') {
          modalActions.push({ action: 'type', elementIndex: el.index, value: val });
        }
      }
    } else if (el.tag === 'select') {
      const currentVal = (el.value || '').toLowerCase();
      if (!currentVal || /^(select|choose|--|please)/.test(currentVal)) {
        const picked = pickSelectOptionForQuestion(el, profile);
        if (picked) {
          modalActions.push({ action: 'select', elementIndex: el.index, value: picked });
        }
      }
    } else if (el.inModal && (el.type === 'checkbox' || el.role === 'checkbox') && el.checked === false) {
      const lbl = `${el.label} ${el.text}`.toLowerCase();
      if (/\b(agree|terms|privacy|confirm|certify|accurate|yes|relocate|commute|consent|authorize)\b/.test(lbl)) {
        modalActions.push({ action: 'check', elementIndex: el.index });
      }
    }
  }

  // Also check if a modal Yes/No radio group has no option selected -> prefer "Yes"
  const uncheckedYesRadio = state.elements.find((el) => {
    if (!el.inModal) return false;
    const isRadioLike = el.type === 'radio' || el.role === 'radio' || el.tag === 'label';
    if (!isRadioLike || el.checked === true) return false;
    const txt = `${el.text} ${el.label}`.trim().toLowerCase();
    return txt === 'yes' && !session.clickedElementSignatures.has(getElementActionSignature(el));
  });
  if (uncheckedYesRadio && modalActions.length < 6) {
    modalActions.push({ action: uncheckedYesRadio.tag === 'label' ? 'click' : 'check', elementIndex: uncheckedYesRadio.index });
  }

  // Look for modal progression CTA ("Next", "Review", "Continue", "Submit application")
  const modalSubmitBtn = state.elements.find((el) => {
    if (!el.inModal) return false;
    if (el.tag !== 'button' && el.role !== 'button' && el.tag !== 'a' && el.type !== 'submit') return false;
    if (session.clickedElementSignatures.has(getElementActionSignature(el))) return false;
    const t = `${el.text} ${el.label}`.toLowerCase().trim();
    return /\b(submit application|send application|confirm apply|complete application|confirm booking)\b/.test(t);
  });

  const modalNextBtn = state.elements.find((el) => {
    if (!el.inModal) return false;
    if (el.tag !== 'button' && el.role !== 'button' && el.tag !== 'a' && el.type !== 'submit') return false;
    if (session.clickedElementSignatures.has(getElementActionSignature(el))) return false;
    const t = `${el.text} ${el.label}`.toLowerCase().trim();
    return /^(next|review|review application|continue|proceed|save and continue|continue to next step)$/.test(t);
  });

  if (modalActions.length > 0) {
    if (modalNextBtn && modalActions.length < 6) {
      modalActions.push({ action: 'click', elementIndex: modalNextBtn.index });
    }
    return {
      thought: `Auto-filling ${modalActions.length} application field(s) from your CV.`,
      action: 'batch_actions',
      actions: modalActions,
    };
  }

  if (modalSubmitBtn) {
    return {
      thought: `Clicking final "${modalSubmitBtn.text || modalSubmitBtn.label}" to submit application.`,
      action: session.autoApproveSubmit ? 'click' : 'request_permission_submit',
      elementIndex: modalSubmitBtn.index,
      reason: `Ready to submit application${session.job?.company ? ` to ${session.job.company}` : ''}.`,
    };
  }

  if (modalNextBtn) {
    return {
      thought: `Advancing application step via "${modalNextBtn.text || modalNextBtn.label}".`,
      action: 'click',
      elementIndex: modalNextBtn.index,
    };
  }

  // 4. Replay Learned Human Clicks saved from user interactions on this domain!
  if (learnedActions.length > 0) {
    for (const learned of learnedActions) {
      if (learned.actionType !== 'click') continue;
      const targetText = learned.text.toLowerCase();
      const targetLabel = learned.label.toLowerCase();
      const match = state.elements.find((el) => {
        if (el.tag !== 'button' && el.tag !== 'a' && el.role !== 'button' && el.tag !== 'label') return false;
        if (session.clickedElementSignatures.has(getElementActionSignature(el))) return false;
        const elText = el.text.toLowerCase().trim();
        const elLabel = el.label.toLowerCase().trim();
        if (targetText && elText === targetText) return true;
        if (targetLabel && elLabel === targetLabel) return true;
        return false;
      });
      if (match) {
        return {
          thought: `Replaying learned portal action "${match.text || match.label}" from your saved click training.`,
          action: 'click',
          elementIndex: match.index,
        };
      }
    }
  }

  // 5. Primary Job-Page Apply CTA (LinkedIn Easy Apply, LinkedIn External Apply, Naukri Apply, Apna Apply, Internshala Apply Now, Walk-in)
  const applyCta = matchPrimaryApplyCta(state.elements, session.clickedElementSignatures);
  if (applyCta) {
    return {
      thought: `Clicking "${applyCta.text || applyCta.label}" automatically to start portal submission.`,
      action: 'click',
      elementIndex: applyCta.index,
    };
  }

  return null;
}

/**
 * SELF-VALIDATION LAYER BEFORE HUMAN INTERVENTION:
 * Never interrupt the user until the brain proves NO autonomous Apply CTA, form step, SSO, or recovery scroll remains!
 * When custom portal fields truly cannot be inferred from the CV, collects ALL missing fields in one batch prompt.
 */
function validateAndRecoverBeforeHumanPause(
  session: InternalAgentSession,
  state: { url: string; title: string; visibleText: string; elements: DomInteractiveElement[]; hasCaptchaIframe?: boolean },
  proposed: PlannedBrowserAction,
  learnedActions: LearnedBrowserAction[],
  llmErrorReason?: string
): PlannedBrowserAction {
  // 1. Re-verify deterministic controls & CTAs first (guarantees Apply/Next/Submit/SSO buttons are NEVER missed!)
  const instantOverride = deterministicFastAction(session, state, learnedActions);
  if (instantOverride && instantOverride.action !== 'request_human_intervention') {
    return {
      ...instantOverride,
      thought: `Self-validated screen before pausing — ${instantOverride.thought}`,
    };
  }

  // 2. Check non-modal standard Submit / Next / Continue buttons in external ATS forms (Greenhouse, Lever, Workday, Zoho, company forms)
  const genericFormSubmitOrNext = state.elements.find((el) => {
    if (el.inNavOrFooter) return false;
    if (el.tag !== 'button' && el.type !== 'submit' && el.role !== 'button' && el.tag !== 'a') return false;
    if (session.clickedElementSignatures.has(getElementActionSignature(el))) return false;
    const t = `${el.text} ${el.label} ${el.value}`.replace(/\s+/g, ' ').trim().toLowerCase();
    if (!t || t.length > 48) return false;
    return /^(submit application|submit|send application|next|continue|proceed|save & continue|review)$/.test(t);
  });
  if (genericFormSubmitOrNext && !state.elements.some((e) => e.tag === 'input' && e.type === 'password')) {
    const t = `${genericFormSubmitOrNext.text} ${genericFormSubmitOrNext.label}`.toLowerCase();
    const isFinalSubmit = /\b(submit application|send application|submit)\b/.test(t);
    return {
      thought: `Self-validated application form control "${genericFormSubmitOrNext.text || genericFormSubmitOrNext.label}" and continuing autonomously.`,
      action: isFinalSubmit && !session.autoApproveSubmit ? 'request_permission_submit' : 'click',
      elementIndex: genericFormSubmitOrNext.index,
      reason: isFinalSubmit ? `Ready to submit application${session.job?.company ? ` to ${session.job.company}` : ''}.` : undefined,
    };
  }

  // 3. Verify whether an actual OTP, CAPTCHA, or password login wall is present
  const hasPasswordField = state.elements.some((el) => el.tag === 'input' && el.type === 'password');
  const hasOtpField = state.elements.some(
    (el) =>
      el.tag === 'input' &&
      /\b(otp|one[\s-]?time|verification[\s-]?code|enter[\s-]?code)\b/i.test(`${el.label} ${el.placeholder} ${el.name}`)
  );
  if (hasOtpField || state.hasCaptchaIframe) {
    return {
      thought: hasOtpField
        ? 'Self-validation confirmed portal is waiting for a one-time OTP verification code.'
        : 'Self-validation confirmed an interactive CAPTCHA challenge on screen.',
      action: 'request_human_intervention',
      interventionType: 'otp_or_captcha',
      reason: hasOtpField
        ? 'Enter the OTP verification code below (your login stays saved permanently once signed in), then click Continue Auto-Apply.'
        : 'Complete the CAPTCHA challenge on the live screen, then click Continue Auto-Apply.',
    };
  }
  if (hasPasswordField) {
    return {
      thought: 'Self-validation confirmed a password login form with no active SSO button.',
      action: 'request_human_intervention',
      interventionType: 'login_required',
      reason: 'Sign in once on the live browser screen below (cookies save automatically), then click Continue Auto-Apply.',
    };
  }

  // 4. Collect ALL unanswered custom form questions at once so user answers everything in 1 pass instead of clicking element by element
  const missingFields = collectUnansweredCustomFields(state.elements);
  if (missingFields.length > 0) {
    const names = missingFields
      .slice(0, 4)
      .map((f) => f.label)
      .join(', ');
    const more = missingFields.length > 4 ? ` (+${missingFields.length - 4} more)` : '';
    return {
      thought: `Collected ${missingFields.length} custom portal field(s) not covered by your CV: ${names}${more}.`,
      action: 'request_human_intervention',
      interventionType: 'manual_review',
      missingFields,
      reason: `Please fill these ${missingFields.length} required detail(s) below in one step (${names}${more}) and click Submit Answers & Continue.`,
    };
  }

  // 5. Try one autonomous scroll down if we haven't scrolled yet on this URL
  const alreadyScrolledOnStep = session.steps.slice(-2).some((s) => s.actionType === 'scroll');
  if (!alreadyScrolledOnStep && session.stepCount < session.maxSteps - 2) {
    return {
      thought: 'Self-validation scrolling down once to inspect lower form controls or Apply buttons.',
      action: 'scroll',
      direction: 'down',
    };
  }

  return {
    thought: proposed.thought || llmErrorReason || 'Self-validation confirmed human review is needed on this custom portal screen.',
    action: 'request_human_intervention',
    interventionType: proposed.interventionType || 'manual_review',
    reason:
      proposed.reason ||
      (llmErrorReason
        ? `Autonomous planner hit an obstacle (${llmErrorReason}). Click the target button on the live screen or click Open Tab, then click Continue Auto-Apply.`
        : 'Click directly on the live browser screen to finish this custom portal step, then click Continue Auto-Apply.'),
  };
}

async function planNextBrowserAction(
  session: InternalAgentSession,
  state: {
    url: string;
    title: string;
    visibleText: string;
    elements: DomInteractiveElement[];
    screenshotBase64: string;
    hasCaptchaIframe?: boolean;
    hasAppliedDisabledButton?: boolean;
  },
  connectedPortalsSummary: string,
  learnedActions: LearnedBrowserAction[]
): Promise<PlannedBrowserAction> {
  const instant = deterministicFastAction(session, state, learnedActions);
  if (instant) return instant;

  const profile = session.profile || {};
  const pkg = session.tailoredPackage;
  const cvDossier = buildFullCandidateCvDossier(profile, pkg);

  const historySummary = session.steps
    .slice(-8)
    .map((s) => `Step ${s.step}: [${s.actionType}] ${s.actionDetail} (${s.status})`)
    .join('\n');

  const learnedHints = learnedActions
    .slice(0, 5)
    .map((a) => `- User previously clicked/filled "${a.text || a.label || a.name}" on ${a.urlPattern}`)
    .join('\n');

  const systemInstruction = `You are A&I Career Consultancy's intelligent autonomous Browser Agent controlling a persistent non-incognito Chromium browser (viewport 1280x760).
You receive BOTH the live screenshot AND a modal-first interactive DOM list with pixel coordinates @(cx,cy).

CORE INTELLIGENCE RULES:
1. STRICT 3-PORTAL RULE (LinkedIn, Naukri, Apna): Complete applications directly on LinkedIn, Naukri, or Apna. NEVER navigate to Google Search or generic search bars to look for other jobs.
2. VISUAL SCREENSHOT & COORDINATE CLICKING:
   - Inspect BOTH the screenshot image and the DOM elements list.
   - If the screen already shows "Applied successfully", "Your application is successfully sent", "Already applied", or a disabled "Applied" status button, IMMEDIATELY return action "done"!
   - If a UI button or modal action is visible in the screenshot but cannot be clicked reliably via elementIndex, return action "click_coordinates" with exact {"x": <0..1280>, "y": <0..760>}.
3. APPLY & SCREENING QUESTIONNAIRES:
   - Click "Apply", "Easy Apply", "Quick Apply", "Apply Now", "Apply for Walk-in", "Book Interview", "Send Application".
   - Fill screening forms from CANDIDATE CV DOSSIER using "batch_actions" (up to 6 actions at once), and advance via Next / Continue / Review.
4. SAVED LOGINS:
   - If "Continue with Google" SSO is shown on a login screen, click it automatically.
   - Choose "request_human_intervention" ONLY for a genuine OTP input box, interactive CAPTCHA puzzle, password wall without SSO, or required custom fields missing from CV.
5. FINAL SUBMISSION GATE:
   - Before clicking FINAL irreversible "Submit Application", choose "request_permission_submit" (unless autoApproveSubmit is active).

Return ONLY valid JSON matching this schema (no markdown, no explanation outside JSON):
{
  "thought": "Brief reasoning referencing what you see visually in the screenshot & DOM",
  "action": "click|click_coordinates|type|select|check|upload_cv|scroll|navigate|wait|batch_actions|request_permission_submit|request_human_intervention|done",
  "elementIndex": 0,
  "x": 0,
  "y": 0,
  "value": "",
  "url": "",
  "direction": "down",
  "actions": [
    {"action": "click|click_coordinates|type|select|check|upload_cv|scroll|wait", "elementIndex": 0, "x": 0, "y": 0, "value": "", "direction": "down"}
  ],
  "summary": "",
  "reason": "",
  "interventionType": "login_required|otp_or_captcha|manual_review"
}`;

  const userPrompt = `GOAL: ${session.goal}
MODE: ${session.mode}
TARGET JOB: ${session.job?.title || 'N/A'} at ${session.job?.company || 'N/A'} (${session.job?.location || 'Kolkata'})
${session.extraInstruction ? `USER GUIDANCE: ${session.extraInstruction}\n` : ''}
CONNECTED PORTALS IN THIS BROWSER: ${connectedPortalsSummary}
${learnedHints ? `LEARNED PAST USER CLICKS ON THIS PORTAL:\n${learnedHints}\n` : ''}
PAGE: ${state.url} (${state.title}) | CV Attached: ${session.cvAttached} | HR Email Found: ${session.discoveredEmail || 'None'}

CANDIDATE CV DOSSIER (use strictly verified facts to answer all questionnaires & forms):
${cvDossier}

RECENT HISTORY:
${historySummary || '(Start)'}

INTERACTIVE ELEMENTS (MODAL elements first, with @(cx,cy) screen pixel coordinates):
${buildCompactDomPrompt(state.elements) || '(None)'}

VISIBLE TEXT:
${state.visibleText.slice(0, 2600)}`;

  const validateParsedPlan = (parsed: PlannedBrowserAction | null): PlannedBrowserAction | null => {
    if (!parsed || typeof parsed.action !== 'string') return null;
    if (parsed.action === 'click_coordinates') {
      if (
        typeof parsed.x !== 'number' ||
        typeof parsed.y !== 'number' ||
        !Number.isFinite(parsed.x) ||
        !Number.isFinite(parsed.y) ||
        parsed.x < 1 ||
        parsed.y < 1 ||
        parsed.x > VIEWPORT.width ||
        parsed.y > VIEWPORT.height
      ) {
        return null;
      }
      return parsed;
    }
    if (
      ['click', 'type', 'select', 'check', 'request_permission_submit'].includes(parsed.action) &&
      typeof parsed.elementIndex === 'number' &&
      !state.elements.some((e) => e.index === parsed.elementIndex)
    ) {
      return null;
    }
    if (parsed.action === 'batch_actions' && Array.isArray(parsed.actions)) {
      const validSubs = parsed.actions.filter(
        (sub) =>
          sub &&
          typeof sub.action === 'string' &&
          (sub.action !== 'click_coordinates' ||
            (typeof sub.x === 'number' && typeof sub.y === 'number' && sub.x > 0 && sub.y > 0)) &&
          (typeof sub.elementIndex !== 'number' || state.elements.some((e) => e.index === sub.elementIndex))
      );
      if (validSubs.length === 0) return null;
      parsed.actions = validSubs;
    }
    return parsed;
  };

  let lastLlmError = '';
  const providerInfo = getActiveProviderInfo();
  const freeCfg = getFreeLlmConfig();
  const sessionAccountEmail = normalizeAccountEmail(session.accountEmail || session.profile?.email) || undefined;

  // Primary: Free LLM API (multimodal screenshot + DOM) -> OpenRouter fallback if Free LLM fails/invalid JSON
  if (freeCfg || providerInfo.openRouterConfigured) {
    let rawJson = '';
    if (freeCfg) {
      try {
        rawJson = await callFreeLlmChat({
          systemInstruction,
          userPrompt,
          expectJson: true,
          stage: 'browser_agent',
          imageBase64: state.screenshotBase64,
          accountEmail: sessionAccountEmail,
        });
      } catch (err) {
        lastLlmError = err instanceof Error ? err.message : 'Free LLM API request failed';
      }
    }

    let parsed: PlannedBrowserAction | null = null;
    if (rawJson) {
      try {
        parsed = validateParsedPlan(JSON.parse(extractJsonObjectString(rawJson)) as PlannedBrowserAction);
      } catch {
        lastLlmError = 'Free LLM API returned malformed JSON';
        appendBackendLog(sessionAccountEmail, {
          category: 'browser_error',
          level: 'error',
          company: session.job?.company || 'Browser Planner',
          title: session.job?.title || 'Planner Parse Error',
          portal: state.url,
          url: state.url,
          portalStatus: 'failed',
          emailStatus: 'none',
          summary: lastLlmError,
          backendDetail: `Raw planner output: ${rawJson.slice(0, 600)}`,
        });
      }
    }

    if (!parsed && providerInfo.openRouterConfigured) {
      try {
        const fallbackJson = await callOpenRouterChat({
          systemInstruction,
          userPrompt,
          expectJson: true,
          stage: 'browser_agent',
          fallbackUsed: Boolean(freeCfg),
          imageBase64: state.screenshotBase64,
          accountEmail: sessionAccountEmail,
        });
        parsed = validateParsedPlan(JSON.parse(extractJsonObjectString(fallbackJson)) as PlannedBrowserAction);
      } catch (err) {
        if (!lastLlmError) {
          lastLlmError = err instanceof Error ? err.message : 'OpenRouter fallback failed';
        }
      }
    }

    if (parsed) {
      session.llmParseMissCount = 0;
      if (parsed.action === 'request_human_intervention') {
        return validateAndRecoverBeforeHumanPause(session, state, parsed, learnedActions, lastLlmError);
      }
      return parsed;
    }
  }

  // Gemini multimodal fallback only when Free LLM API is NOT configured and Gemini fallback is enabled
  if (!isGeminiDisabled() && hasGeminiKey() && state.screenshotBase64) {
    try {
      const response = await generateGeminiWithFallback(
        {
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: 'image/jpeg',
                  data: state.screenshotBase64,
                },
              },
              { text: userPrompt },
            ],
          },
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
          },
        },
        ['gemini-3.5-flash-lite', 'gemini-4-hydrogen']
      );

      const rawText = (response.text || '').trim();
      const parsed = validateParsedPlan(JSON.parse(extractJsonObjectString(rawText)) as PlannedBrowserAction);
      if (parsed) {
        session.llmParseMissCount = 0;
        if (parsed.action === 'request_human_intervention') {
          return validateAndRecoverBeforeHumanPause(session, state, parsed, learnedActions);
        }
        return parsed;
      }
    } catch (err) {
      lastLlmError = lastLlmError || (err instanceof Error ? err.message : 'Gemini fallback error');
    }
  }

  session.llmParseMissCount += 1;
  return validateAndRecoverBeforeHumanPause(
    session,
    state,
    {
      thought: lastLlmError || 'Autonomous planner evaluating screen before flagging.',
      action: 'request_human_intervention',
      interventionType: 'manual_review',
    },
    learnedActions,
    lastLlmError
  );
}

async function executeSinglePlannedAction(
  session: InternalAgentSession,
  act: SinglePlannedAction,
  elements: DomInteractiveElement[],
  thoughtPrefix?: string
): Promise<void> {
  const targetEl =
    typeof act.elementIndex === 'number'
      ? elements.find((e) => e.index === act.elementIndex)
      : undefined;

  if (act.action === 'click_coordinates') {
    if (typeof act.x !== 'number' || typeof act.y !== 'number') {
      throw new Error('Missing x/y coordinates for click_coordinates.');
    }
    const cx = Math.max(2, Math.min(VIEWPORT.width - 2, Math.round(act.x)));
    const cy = Math.max(2, Math.min(VIEWPORT.height - 2, Math.round(act.y)));
    const popupPromise = session.page.context().waitForEvent('page', { timeout: 1800 }).catch(() => null);
    await session.page.mouse.click(cx, cy);
    const popup = await popupPromise;
    if (popup && !popup.isClosed()) {
      await popup.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => undefined);
      if (popup.url() === 'about:blank') {
        await popup.waitForTimeout(1400).catch(() => undefined);
      }
      const popupUrl = popup.isClosed() ? '' : popup.url();
      if (popupUrl && /^https?:\/\//i.test(popupUrl)) {
        const normalizedPopupUrl = normalizePortalJobUrl(popupUrl);
        if (normalizedPopupUrl !== popupUrl && isSupportedChromiumJobPortalUrl(normalizedPopupUrl, true)) {
          await popup.goto(normalizedPopupUrl, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => undefined);
        }
        session.page = popup;
      } else {
        await popup.close().catch(() => undefined);
      }
    } else {
      await session.page.waitForTimeout(550);
    }

    appendStep(session, {
      thought: thoughtPrefix || `Clicked screen position (${cx}, ${cy}).`,
      actionType: 'click_coordinates',
      actionDetail: `Clicked coordinates (${cx}, ${cy})`,
      status: 'done',
    });
    await persistStorageStateSnapshot(session.page.context(), session.accountEmail || undefined).catch(() => undefined);
  } else if (act.action === 'click') {
    if (typeof act.elementIndex !== 'number') throw new Error('Missing element index for click.');
    const locator = session.page.locator(`[data-cadence-agent-id="${act.elementIndex}"]`).first();
    await locator.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);

    const popupPromise = session.page.context().waitForEvent('page', { timeout: 1800 }).catch(() => null);
    await locator.click({ timeout: 4000 }).catch(async () => {
      await locator.click({ timeout: 2500, force: true });
    });
    const popup = await popupPromise;
    if (popup && !popup.isClosed()) {
      await popup.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => undefined);
      // Wait briefly if popup starts at about:blank before redirecting
      if (popup.url() === 'about:blank') {
        await popup.waitForTimeout(1400).catch(() => undefined);
      }
      const popupUrl = popup.isClosed() ? '' : popup.url();
      if (popupUrl && /^https?:\/\//i.test(popupUrl)) {
        const normalizedPopupUrl = normalizePortalJobUrl(popupUrl);
        if (normalizedPopupUrl !== popupUrl && isSupportedChromiumJobPortalUrl(normalizedPopupUrl, true)) {
          await popup.goto(normalizedPopupUrl, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => undefined);
        }
        session.page = popup;
      } else {
        // Never switch session.page to an empty about:blank popup tab!
        await popup.close().catch(() => undefined);
      }
    } else {
      await session.page.waitForTimeout(450);
    }

    if (targetEl) {
      session.clickedElementSignatures.add(getElementActionSignature(targetEl));
    }
    appendStep(session, {
      thought: thoughtPrefix || `Clicked "${targetEl?.text || targetEl?.label || 'element'}".`,
      actionType: 'click',
      actionDetail: `Clicked [${act.elementIndex}] "${targetEl?.text || targetEl?.label || 'element'}"`,
      status: 'done',
    });
    await persistStorageStateSnapshot(session.page.context(), session.accountEmail || undefined).catch(() => undefined);
  } else if (act.action === 'check') {
    if (typeof act.elementIndex !== 'number') throw new Error('Missing element index for check.');
    const locator = session.page.locator(`[data-cadence-agent-id="${act.elementIndex}"]`).first();
    await locator.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
    await locator.check({ timeout: 2500 }).catch(async () => {
      await locator.click({ timeout: 2500, force: true });
    });
    await session.page.waitForTimeout(220);

    const optLabel = targetEl?.text || targetEl?.label || targetEl?.name || `Option #${act.elementIndex}`;
    session.filledFields = [
      ...session.filledFields.filter((f) => f.label !== optLabel),
      { label: optLabel.slice(0, 48), value: 'Selected' },
    ];
    appendStep(session, {
      thought: thoughtPrefix || `Selected "${optLabel}".`,
      actionType: 'check',
      actionDetail: `Selected [${act.elementIndex}] "${optLabel.slice(0, 60)}"`,
      status: 'done',
    });
  } else if (act.action === 'type') {
    if (typeof act.elementIndex !== 'number' || typeof act.value !== 'string') {
      throw new Error('Missing element or value for type.');
    }
    const locator = session.page.locator(`[data-cadence-agent-id="${act.elementIndex}"]`).first();
    await locator.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
    await locator.fill(act.value, { timeout: 3500 }).catch(async () => {
      await locator.click({ timeout: 2000, force: true });
      await session.page.keyboard.type(act.value || '', { delay: 8 });
    });

    const fieldLabel = targetEl?.label || targetEl?.placeholder || targetEl?.name || `Field #${act.elementIndex}`;
    session.filledFields = [
      ...session.filledFields.filter((f) => f.label !== fieldLabel),
      { label: fieldLabel, value: act.value.slice(0, 140) },
    ];
    appendStep(session, {
      thought: thoughtPrefix || `Answered "${fieldLabel}".`,
      actionType: 'type',
      actionDetail: `Filled "${fieldLabel}"`,
      status: 'done',
    });
  } else if (act.action === 'select') {
    if (typeof act.elementIndex !== 'number' || typeof act.value !== 'string') {
      throw new Error('Missing element or option for select.');
    }
    const locator = session.page.locator(`[data-cadence-agent-id="${act.elementIndex}"]`).first();
    await locator.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
    await locator.selectOption({ label: act.value }).catch(async () => {
      await locator.selectOption(act.value || '');
    });
    const fieldLabel = targetEl?.label || targetEl?.name || `Dropdown #${act.elementIndex}`;
    session.filledFields = [
      ...session.filledFields.filter((f) => f.label !== fieldLabel),
      { label: fieldLabel, value: act.value.slice(0, 100) },
    ];
    appendStep(session, {
      thought: thoughtPrefix || `Selected "${act.value}".`,
      actionType: 'select',
      actionDetail: `Selected "${act.value}"`,
      status: 'done',
    });
  } else if (act.action === 'upload_cv') {
    if (session.cvFilePath) {
      const locator =
        typeof act.elementIndex === 'number'
          ? session.page.locator(`[data-cadence-agent-id="${act.elementIndex}"]`).first()
          : session.page.locator('input[type="file"]').first();
      await locator.setInputFiles(session.cvFilePath, { timeout: 4500 });
      session.cvAttached = true;
      appendStep(session, {
        thought: thoughtPrefix || 'Attached tailored CV PDF.',
        actionType: 'upload_cv',
        actionDetail: `Uploaded ${path.basename(session.cvFilePath)}`,
        status: 'done',
      });
    }
  } else if (act.action === 'scroll') {
    await session.page.mouse.wheel(0, act.direction === 'up' ? -520 : 520);
    await session.page.waitForTimeout(300);
    appendStep(session, {
      thought: thoughtPrefix || `Scrolled ${act.direction || 'down'}.`,
      actionType: 'scroll',
      actionDetail: `Scrolled ${act.direction || 'down'}`,
      status: 'done',
    });
  } else if (act.action === 'wait') {
    await session.page.waitForTimeout(1500);
    appendStep(session, {
      thought: thoughtPrefix || 'Waited briefly for portal screen to settle.',
      actionType: 'wait',
      actionDetail: 'Waited 1.5s for dynamic content',
      status: 'done',
    });
  } else if (act.action === 'navigate' && act.url) {
    const safeNextUrl = assertSafePublicUrl(act.url);
    if (session.mode === 'job_apply' && isDisallowedJobSearchRedirect(safeNextUrl)) {
      appendStep(session, {
        thought: 'Blocked redirect to search engine / generic job search page — staying on direct job portal URL.',
        actionType: 'wait',
        actionDetail: 'Stayed strictly on direct job posting URL',
        status: 'done',
      });
      return;
    }
    await session.page.goto(safeNextUrl, { waitUntil: 'domcontentloaded', timeout: 12000 });
    await session.page.waitForTimeout(450);
    appendStep(session, {
      thought: thoughtPrefix || `Navigated to ${safeNextUrl}.`,
      actionType: 'navigate',
      actionDetail: `Opened ${safeNextUrl}`,
      status: 'done',
    });
  }
}

function applyObstacleOrPause(
  session: InternalAgentSession,
  params: {
    pendingType: AgentPendingAction['type'];
    message: string;
    stepActionType: string;
    stepDetail: string;
    missingFields?: AgentMissingField[];
  }
) {
  if (session.handsFreeAutoAdvance && session.mode === 'job_apply') {
    session.status = 'error';
    session.pendingAction = null;
    session.errorMessage = `MANUAL_FLAG_NEEDED: ${params.message}`;
    appendStep(session, {
      thought: `${params.message} — flagged for manual review and advancing to next job.`,
      actionType: 'error',
      actionDetail: `${params.stepDetail} (flagged & auto-advancing)`,
      status: 'error',
    });
    return;
  }

  session.status = 'awaiting_human';
  session.pendingAction = {
    type: params.pendingType,
    message: params.message,
    ...(params.missingFields && params.missingFields.length > 0 ? { missingFields: params.missingFields } : {}),
  };
  appendStep(session, {
    thought: params.message,
    actionType: params.stepActionType,
    actionDetail: params.stepDetail,
    status: 'paused',
  });
}

async function handleExternalRedirectIfOffSupportedPortals(
  session: InternalAgentSession,
  state: { url: string; visibleText: string }
): Promise<boolean> {
  if (session.mode !== 'job_apply' || !state.url || state.url === 'about:blank') return false;
  if (isSupportedChromiumJobPortalUrl(state.url, true)) return false;

  // Allow temporary OAuth/SSO bounces only if URL explicitly carries linkedin/naukri/apna redirect target
  if (/accounts\.google\.com|appleid\.apple\.com|microsoftonline\.com/i.test(state.url)) {
    return false;
  }

  // Extract any direct HR email or phone before closing/exiting external company page
  try {
    const html = await session.page.content().catch(() => '');
    const extracted = extractContactsFromHtmlOrText({ html, text: state.visibleText });
    if (extracted.emails.length > 0 && !session.discoveredEmail) {
      const classified = classifyAndRankCompanyEmails({
        emails: extracted.emails,
        companyName: session.job?.company || '',
        companyWebsiteUrl: state.url,
        scrapedFromOfficialWebsite: true,
      });
      if (classified.bestEmail) session.discoveredEmail = classified.bestEmail;
    }
    if (extracted.phones.length > 0 && !session.discoveredPhone) {
      session.discoveredPhone = extracted.phones[0];
    }
  } catch {
    // non-fatal
  }

  let host = 'external-website';
  try {
    host = new URL(state.url).hostname.replace(/^www\./, '');
  } catch {
    // keep default
  }

  session.status = 'error';
  session.pendingAction = null;
  session.errorMessage = `EXTERNAL_WEBSITE_REDIRECT: ${state.url} — Redirected off LinkedIn/Naukri/Apna to external website (${host}). Chromium auto-apply is restricted to LinkedIn, Naukri, and Apna.`;
  appendStep(session, {
    thought: `External company website detected (${host}). Stopping Chromium automation cleanly and handing off to HR email / manual flag list.`,
    actionType: 'error',
    actionDetail: `External site (${host}) — restricted from Chromium auto-apply`,
    status: 'error',
  });
  return true;
}

async function executeAgentLoop(session: InternalAgentSession) {
  if (session.loopActive || session.mode === 'portal_login') return;
  session.loopActive = true;
  session.status = 'running';
  session.stopRequested = false;
  session.pendingAction = null;
  session.errorMessage = '';
  session.updatedAt = Date.now();

  let transientWaitCount = 0;
  let lastFailedSignature = '';
  const sessionAccountEmail = normalizeAccountEmail(session.accountEmail || session.profile?.email) || undefined;

  try {
    // Snapshot which portals are already signed in for THIS active user
    const portalStatuses = await getConnectedPortalSessions(sessionAccountEmail).catch(() => []);
    const connectedNames = portalStatuses.filter((p) => p.connected).map((p) => p.name);
    const connectedPortalsSummary =
      connectedNames.length > 0 ? connectedNames.join(', ') : 'None detected yet';

    while (!session.stopRequested && !session.forceAborted && session.stepCount < session.maxSteps) {
      let state = await capturePageState(session);
      if (session.stopRequested || session.forceAborted) break;

      // Blank-screen guard: if page went blank or failed to paint, wait & recover back to direct job URL instead of stalling
      if (
        session.mode === 'job_apply' &&
        (!state.url || state.url === 'about:blank' || (state.visibleText.trim().length < 25 && state.elements.length === 0))
      ) {
        await session.page.waitForTimeout(1500);
        state = await capturePageState(session);
        if (
          (!state.url || state.url === 'about:blank' || (state.visibleText.trim().length < 25 && state.elements.length === 0)) &&
          transientWaitCount < 2
        ) {
          transientWaitCount += 1;
          const fallbackDirectUrl = session.job?.sourceUrl
            ? normalizePortalJobUrl(assertSafePublicUrl(session.job.sourceUrl))
            : '';
          if (fallbackDirectUrl) {
            appendStep(session, {
              thought: 'Portal screen went blank — reloading direct job posting URL cleanly.',
              actionType: 'navigate',
              actionDetail: `Recovered blank tab -> ${fallbackDirectUrl}`,
              status: 'done',
            });
            await session.page.goto(fallbackDirectUrl, { waitUntil: 'domcontentloaded', timeout: 14000 }).catch(() => undefined);
            await session.page.waitForTimeout(900);
            state = await capturePageState(session);
          }
        }
        if (
          !state.url ||
          state.url === 'about:blank' ||
          (state.visibleText.trim().length < 25 && state.elements.length === 0)
        ) {
          applyObstacleOrPause(session, {
            pendingType: 'manual_review',
            message:
              'The portal returned a blank page (often due to bot protection or an expired redirect).',
            stepActionType: 'awaiting_human',
            stepDetail: 'Blank portal page detected — did NOT mark as applied',
          });
          return;
        }
      }

      // Restrict Chromium automation strictly to LinkedIn, Naukri, and Apna
      if (await handleExternalRedirectIfOffSupportedPortals(session, state)) {
        await persistStorageStateSnapshot(session.page.context(), sessionAccountEmail).catch(() => undefined);
        return;
      }

      // Early explicit confirmation guard BEFORE running any blockers or planner calls!
      // Fixes false stalls on "Applied successfully / Your application is successfully sent to HR / Applied" screens.
      if (session.mode === 'job_apply') {
        const earlyVerify = findPortalConfirmationEvidence(session, state);
        if (earlyVerify.confirmed) {
          session.finalSummary = earlyVerify.evidence || 'Verified portal confirmation detected.';
          session.status = 'completed';
          appendStep(session, {
            thought: `Verified portal confirmation on screen: ${earlyVerify.evidence}.`,
            actionType: 'done',
            actionDetail: session.finalSummary,
            status: 'done',
          });
          await persistStorageStateSnapshot(session.page.context(), sessionAccountEmail).catch(() => undefined);
          return;
        }
      }

      // 0. If Google "Choose an account" appears during SSO (e.g. LinkedIn Continue with Google), auto-pick ONLY active user!
      if (/accounts\.google\.com/i.test(state.url) && sessionAccountEmail) {
        const picked = await autoSelectActiveGoogleAccountOnPage(session.page, sessionAccountEmail);
        if (picked.selected) {
          appendStep(session, {
            thought: picked.message,
            actionType: 'auto_login',
            actionDetail: `Selected active Google account (${sessionAccountEmail})`,
            status: 'done',
          });
          await persistStorageStateSnapshot(session.page.context(), sessionAccountEmail);
          state = await capturePageState(session);
          if (session.stopRequested || session.forceAborted) break;
        }
      }

      // 1. Auto-Credential Sign-In if a login form/password modal appears (never pauses unnecessarily!)
      if (session.mode === 'job_apply') {
        const portalKeyHere = detectPortalKeyFromUrl(state.url);
        const hasVisiblePassword = state.elements.some((el) => el.tag === 'input' && el.type === 'password');
        const looksLikeGoogleSignIn = /accounts\.google\.com/i.test(state.url);
        if (
          portalKeyHere &&
          (hasVisiblePassword || looksLikeGoogleSignIn) &&
          !session.autoLoginAttemptedPortals.has(portalKeyHere)
        ) {
          session.autoLoginAttemptedPortals.add(portalKeyHere);
          const autoRes = await attemptPortalAutoFillLogin(
            session.page,
            state.url,
            sessionAccountEmail,
            portalKeyHere
          );
          if (autoRes.attempted) {
            appendStep(session, {
              thought: autoRes.message,
              actionType: 'auto_login',
              actionDetail: autoRes.submitted
                ? `Auto-signed into ${portalKeyHere} using saved credentials`
                : `Pre-filled saved ${portalKeyHere} login`,
              status: 'done',
            });
            await persistStorageStateSnapshot(session.page.context(), sessionAccountEmail);
            state = await capturePageState(session);
            if (session.stopRequested || session.forceAborted) break;
          }
        }
      }

      // 2. Suspicion / Safety / Closed Notice Auto-Skip (NEVER ask user to click manually!)
      const masterMem = getMasterAgentMemory(sessionAccountEmail);
      if (session.mode === 'job_apply' && masterMem.settings.skipSuspiciousJobs !== false) {
        const sus = detectSuspiciousOrClosedJobWall(state.title, state.visibleText, state.elements);
        if (sus) {
          session.status = 'error';
          session.errorMessage = sus.message;
          appendStep(session, {
            thought: sus.message,
            actionType: 'suspicion_skip',
            actionDetail:
              sus.kind === 'suspicion'
                ? 'Detected suspicious job / safety notice — skipped automatically'
                : 'Job posting is closed — skipped automatically',
            status: 'done',
          });
          await persistStorageStateSnapshot(session.page.context(), sessionAccountEmail).catch(() => undefined);
          return;
        }
      }

      // 2b. Live-Page CV Qualification Gate (checks full rendered requirements like "Experience: Minimum 1 Year")
      if (
        session.mode === 'job_apply' &&
        !session.qualificationChecked &&
        state.visibleText.trim().length >= 80 &&
        masterMem.settings.enforceQualificationCheck !== false
      ) {
        const qual = evaluateCandidateQualification({
          profile: session.profile,
          jobTitle: session.job?.title,
          jobDescription: session.job?.description,
          requirements: session.job?.requirements,
          livePageText: state.visibleText,
        });
        session.qualificationChecked = true;
        if (!qual.qualified) {
          session.status = 'error';
          session.errorMessage = `SKIP_QUALIFICATION_MISMATCH: ${qual.reason}`;
          appendStep(session, {
            thought: `CV qualification check failed (${qual.reason}) — skipping automatically.`,
            actionType: 'qualification_skip',
            actionDetail: qual.shortLabel,
            status: 'done',
          });
          await persistStorageStateSnapshot(session.page.context(), sessionAccountEmail).catch(() => undefined);
          return;
        }
      }

      // 3. Strict blocker check (never false-triggers on footer text or already-logged-in pages)
      const wall = detectStrictBlockingWall(
        state.title,
        state.visibleText,
        state.elements,
        state.hasCaptchaIframe
      );
      if (wall && wall.kind === 'transient_check' && transientWaitCount < 2) {
        transientWaitCount += 1;
        appendStep(session, {
          thought: wall.message,
          actionType: 'wait',
          actionDetail: 'Auto-waiting for transient browser check to clear',
          status: 'done',
        });
        await session.page.waitForTimeout(1800);
        continue;
      }
      if (wall && wall.kind === 'bot_blocked' && session.mode === 'job_apply') {
        session.status = 'error';
        session.errorMessage = wall.message;
        appendStep(session, {
          thought: wall.message,
          actionType: 'error',
          actionDetail: 'Portal WAF blocked cloud browser — moving to HR email fallback',
          status: 'error',
        });
        return;
      }
      if (wall && wall.kind === 'otp_or_captcha' && session.mode === 'job_apply') {
        applyObstacleOrPause(session, {
          pendingType: 'otp_or_captcha',
          message: wall.message,
          stepActionType: 'otp_or_captcha',
          stepDetail: 'OTP / interactive CAPTCHA verification needed',
        });
        return;
      }

      // 4. TURBO BATCH FORM FILL (fills standard profile fields + CV upload in <350ms!)
      if (session.mode === 'job_apply') {
        const batchRes = await runTurboBatchFormFill(session, state.elements);
        if (batchRes.filledCount > 0 || batchRes.attachedCvNow) {
          await persistStorageStateSnapshot(session.page.context(), sessionAccountEmail).catch(() => undefined);
          state = await capturePageState(session);
          if (session.stopRequested || session.forceAborted) break;
        }
      }

      // 5. Autonomous Brain: learned click replay + deterministic Easy Apply/screening + Multimodal LLM
      const learnedActions = getLearnedBrowserActionsForDomain(sessionAccountEmail, state.url);
      const plan = await planNextBrowserAction(session, state, connectedPortalsSummary, learnedActions);
      if (session.stopRequested || session.forceAborted) break;

      const targetEl =
        typeof plan.elementIndex === 'number'
          ? state.elements.find((e) => e.index === plan.elementIndex)
          : undefined;

      if (plan.action === 'done') {
        if (session.mode === 'job_apply') {
          const verify = findPortalConfirmationEvidence(session, state);
          if (!verify.confirmed) {
            applyObstacleOrPause(session, {
              pendingType: 'manual_review',
              message: verify.reason,
              stepActionType: 'awaiting_human',
              stepDetail: 'Portal submission could not be confirmed automatically',
            });
            await capturePageState(session);
            await persistStorageStateSnapshot(session.page.context(), sessionAccountEmail);
            return;
          }
          session.finalSummary = verify.evidence || plan.summary || plan.thought || 'Verified portal submission.';
        } else {
          session.finalSummary = plan.summary || plan.thought || 'Browser agent completed the task.';
        }
        session.status = 'completed';
        appendStep(session, {
          thought: plan.thought || 'Verified portal application completed.',
          actionType: 'done',
          actionDetail: session.finalSummary,
          status: 'done',
        });
        await capturePageState(session);
        await persistStorageStateSnapshot(session.page.context(), sessionAccountEmail);
        if (!session.page.isClosed()) {
          await session.page.close().catch(() => undefined);
        }
        return;
      }

      if (plan.action === 'request_human_intervention') {
        const currentPortalKey = detectPortalKeyFromUrl(state.url);
        const isConnectedPortal = Boolean(
          currentPortalKey && portalStatuses.some((p) => p.key === currentPortalKey && p.connected)
        );
        const hasPasswordOrSignupWall =
          plan.interventionType === 'login_required' ||
          state.elements.some((el) => el.tag === 'input' && el.type === 'password') ||
          /\b(create account|sign up|register to apply|login to apply|sign in to apply)\b/i.test(
            `${plan.reason || ''} ${state.visibleText.slice(0, 600)}`
          );

        if (session.mode === 'job_apply' && !isConnectedPortal && hasPasswordOrSignupWall) {
          let host = 'external-site';
          try {
            host = new URL(state.url).hostname.replace(/^www\./, '');
          } catch {
            // keep default
          }
          session.status = 'error';
          session.errorMessage = `SIGNUP_WALL_UNCONNECTED: External website (${host}) requires creating a new account or unconnected login.`;
          appendStep(session, {
            thought: `Detected unconnected login/signup wall on ${host}. Handing off to Master Agent for HR email fallback or manual flag.`,
            actionType: 'error',
            actionDetail: `Unconnected login wall on ${host} — bypassed automatically`,
            status: 'error',
          });
          await persistStorageStateSnapshot(session.page.context(), sessionAccountEmail);
          return;
        }

        applyObstacleOrPause(session, {
          pendingType: plan.interventionType || 'manual_review',
          message:
            plan.reason ||
            plan.thought ||
            'Verification or custom portal step needed — flagged for manual check.',
          stepActionType: 'awaiting_human',
          stepDetail:
            plan.reason ||
            plan.thought ||
            'Verification or custom portal step needed',
          missingFields: Array.isArray(plan.missingFields) && plan.missingFields.length > 0 ? plan.missingFields : undefined,
        });
        await persistStorageStateSnapshot(session.page.context(), sessionAccountEmail);
        return;
      }

      const isSubmitLikeClick =
        plan.action === 'click' &&
        targetEl &&
        /\b(submit application|send application|confirm apply|final submit|complete application|confirm interview|confirm slot|book walk-?in)\b/i.test(
          `${targetEl.text} ${targetEl.label} ${targetEl.value}`
        );

      if (
        (plan.action === 'request_permission_submit' || (isSubmitLikeClick && !session.autoApproveSubmit)) &&
        !session.autoApproveSubmit
      ) {
        session.status = 'awaiting_permission';
        session.pendingAction = {
          type: 'submit_application',
          message:
            plan.reason ||
            `Ready to submit application${session.job?.company ? ` to ${session.job.company}` : ''}. Review the filled details and click "Approve & Submit".`,
          targetElementText: targetEl?.text || targetEl?.label || 'Submit Application',
          elementIndex: plan.elementIndex,
        };
        appendStep(session, {
          thought: plan.thought || 'Paused for your final Submit permission.',
          actionType: 'permission_gate',
          actionDetail: `Paused before clicking "${session.pendingAction.targetElementText}"`,
          status: 'paused',
        });
        return;
      }

      // Execute batch_actions (fills an entire screening questionnaire screen in 1 LLM call!) or single action
      try {
        if (plan.action === 'batch_actions' && Array.isArray(plan.actions) && plan.actions.length > 0) {
          const cappedBatch = plan.actions.slice(0, 6);
          for (let i = 0; i < cappedBatch.length; i++) {
            if (session.stopRequested || session.forceAborted) break;
            const sub = cappedBatch[i];
            if (!sub || typeof sub.action !== 'string') continue;
            await executeSinglePlannedAction(
              session,
              sub,
              state.elements,
              i === 0 ? plan.thought : undefined
            );
          }
          lastFailedSignature = '';
        } else {
          const normalizedAction: SinglePlannedAction = {
            action:
              plan.action === 'request_permission_submit'
                ? 'click'
                : (plan.action as SinglePlannedAction['action']),
            elementIndex: plan.elementIndex,
            x: plan.x,
            y: plan.y,
            value: plan.value,
            url: plan.url,
            direction: plan.direction,
          };
          await executeSinglePlannedAction(session, normalizedAction, state.elements, plan.thought);
          lastFailedSignature = '';
        }
      } catch (actionErr) {
        const msg = actionErr instanceof Error ? actionErr.message : 'Step failed';
        const sig = `${plan.action}:${plan.elementIndex ?? `${plan.x ?? ''},${plan.y ?? ''}`}`;
        const repeatHint =
          sig === lastFailedSignature
            ? ' (Repeated failure on same element—try coordinates or scrolling)'
            : '';
        lastFailedSignature = sig;
        appendStep(session, {
          thought: `Step could not complete: ${msg.slice(0, 120)}${repeatHint}`,
          actionType: plan.action,
          actionDetail: repeatHint ? 'Retrying with alternate strategy' : 'Adjusting strategy',
          status: 'error',
        });
      }

      await session.page.waitForTimeout(180);
    }

    if (session.forceAborted) {
      session.status = 'stopped';
      return;
    }

    if (session.stopRequested) {
      session.status = 'stopped';
      appendStep(session, {
        thought: 'Paused cleanly by user.',
        actionType: 'paused',
        actionDetail: 'Browser tab kept open for manual control or resume',
        status: 'paused',
      });
    } else if (session.stepCount >= session.maxSteps && session.status === 'running') {
      applyObstacleOrPause(session, {
        pendingType: 'manual_review',
        message: 'Step limit reached before final confirmation was detected on portal.',
        stepActionType: 'awaiting_human',
        stepDetail: 'Step limit reached without confirmation',
      });
    }

    await capturePageState(session);
    await persistStorageStateSnapshot(session.page.context(), sessionAccountEmail);
  } catch (err) {
    if (!session.forceAborted) {
      session.status = 'error';
      session.errorMessage = err instanceof Error ? err.message : 'Browser agent error.';
      appendStep(session, {
        thought: session.errorMessage,
        actionType: 'error',
        actionDetail: 'Session halted',
        status: 'error',
      });
    }
  } finally {
    session.loopActive = false;
    session.updatedAt = Date.now();
    const finalStatus: string = session.status;
    if (
      session.mode === 'job_apply' &&
      !session.forceAborted &&
      (finalStatus === 'completed' || finalStatus === 'error')
    ) {
      const stepsTrace = session.steps
        .slice(-6)
        .map((s) => `#${s.step} [${s.actionType}] ${s.thought}`)
        .join(' | ');
      appendBackendLog(sessionAccountEmail, {
        category: finalStatus === 'completed' ? 'portal_apply' : 'browser_error',
        level: finalStatus === 'completed' ? 'success' : 'error',
        company: session.job?.company || 'Portal Job',
        title: session.job?.title || 'Application',
        portal: session.currentUrl || 'Portal',
        url: session.currentUrl,
        portalStatus: finalStatus === 'completed' ? 'applied' : 'failed',
        emailStatus: 'none',
        summary:
          finalStatus === 'completed'
            ? session.finalSummary || 'Portal confirmed application.'
            : session.errorMessage || 'Portal session ended with an error.',
        backendDetail: stepsTrace || session.errorMessage || session.finalSummary,
      });
    }
  }
}

export async function startBrowserAgentSession(params: {
  url: string;
  goal?: string;
  mode?: AgentSessionMode;
  job?: Partial<JobApplication>;
  profile?: Partial<CandidateProfile>;
  tailoredPackage?: TailoredPackage | null;
  accountEmail?: string;
  autoApproveSubmit?: boolean;
  handsFreeAutoAdvance?: boolean;
}): Promise<AgentSessionSnapshot> {
  cleanupStaleSessions();

  const cleanActiveEmail = normalizeAccountEmail(params.accountEmail || params.profile?.email) || undefined;
  let safeUrl = normalizePortalJobUrl(assertSafePublicUrl(params.url));
  if (params.mode === 'portal_login' && /accounts\.google\.com/i.test(safeUrl) && cleanActiveEmail) {
    safeUrl = `https://accounts.google.com/ServiceLogin?Email=${encodeURIComponent(cleanActiveEmail)}`;
  }

  // Strictly limit automated Chromium job apply to LinkedIn, Naukri, and Apna
  const requestedMode: AgentSessionMode =
    params.mode === 'custom_task'
      ? 'custom_task'
      : params.mode === 'portal_login'
        ? 'portal_login'
        : 'job_apply';

  if (requestedMode === 'job_apply' && !isSupportedChromiumJobPortalUrl(safeUrl, false)) {
    let extHost = 'external website';
    try {
      extHost = new URL(safeUrl).hostname.replace(/^www\./, '');
    } catch {
      // ignore
    }
    throw new PipelineError(
      `EXTERNAL_WEBSITE_ONLY: Chromium auto-apply is restricted strictly to LinkedIn, Naukri, and Apna (${extHost} will be handled via direct HR email or flagged for manual review).`,
      422,
      'EXTERNAL_WEBSITE_ONLY'
    );
  }

  if (sessions.size >= MAX_ACTIVE_SESSIONS) {
    let oldestId: string | null = null;
    let oldestTs = Infinity;
    for (const [id, s] of sessions.entries()) {
      if (s.updatedAt < oldestTs) {
        oldestTs = s.updatedAt;
        oldestId = id;
      }
    }
    if (oldestId) {
      await closeAgentSession(oldestId);
    }
  }

  const context = await getPersistentBrowserContext(cleanActiveEmail);
  // Always ensure the latest saved & expanded auth cookies are injected before opening any portal tab
  await restoreSavedOriginsIfMissing(context, cleanActiveEmail);
  const page = await context.newPage();
  const sessionId = crypto.randomBytes(12).toString('hex');

  const tempBase = path.join(os.tmpdir(), 'cadence-agent-uploads');
  const tempDir = path.resolve(tempBase, sessionId);
  if (!tempDir.startsWith(tempBase + path.sep)) {
    throw new PipelineError('Invalid session workspace path.', 500, 'INVALID_PATH');
  }
  fs.mkdirSync(tempDir, { recursive: true });

  let cvFilePath: string | null = null;
  if (params.tailoredPackage?.cv) {
    try {
      const pdfBuf = await generatePackagePdfBuffer({
        tailoredPackage: params.tailoredPackage,
        kind: 'cv',
        jobTitle: params.job?.title || 'Application',
        company: params.job?.company || 'Company',
      });
      const filename = sanitizePdfFilename([
        params.tailoredPackage.cv.fullName || params.profile?.fullName || 'Candidate',
        'CV',
        params.job?.company || 'Portal',
      ]);
      const resolvedPdfPath = path.resolve(tempDir, filename);
      if (resolvedPdfPath.startsWith(tempDir + path.sep)) {
        fs.writeFileSync(resolvedPdfPath, pdfBuf);
        cvFilePath = resolvedPdfPath;
      }
    } catch {
      cvFilePath = null;
    }
  }

  const mode: AgentSessionMode = requestedMode;

  const defaultGoal =
    mode === 'portal_login'
      ? `Sign into your account so future job applications stay logged in automatically.`
      : mode === 'job_apply' && params.job?.title
        ? `Open the direct posting link for "${params.job.title}" at ${params.job.company || 'the company'}, fast-fill your verified CV profile & tailored CV PDF, and submit.`
        : `Inspect ${safeUrl} directly and complete the requested task.`;

  const session: InternalAgentSession = {
    sessionId,
    mode,
    status: mode === 'portal_login' ? 'awaiting_human' : 'running',
    goal: (params.goal || '').trim() || defaultGoal,
    job: params.job,
    profile: params.profile,
    tailoredPackage: params.tailoredPackage || null,
    accountEmail: cleanActiveEmail || '',
    autoApproveSubmit: Boolean(params.autoApproveSubmit),
    handsFreeAutoAdvance: Boolean(params.handsFreeAutoAdvance),
    page,
    tempDir,
    cvFilePath,
    currentUrl: safeUrl,
    pageTitle: '',
    screenshotDataUrl: '',
    stepCount: 0,
    maxSteps: 24,
    steps: [],
    discoveredEmail: '',
    discoveredPhone: '',
    filledFields: [],
    cvAttached: false,
    pendingAction:
      mode === 'portal_login'
        ? {
            type: 'login_required',
            message:
              'Complete your 1-time sign-in below, then click "Done — Save Connection".',
          }
        : null,
    finalSummary: '',
    errorMessage: '',
    stopRequested: false,
    forceAborted: false,
    loopActive: false,
    extraInstruction: '',
    autoLoginAttemptedPortals: new Set<string>(),
    clickedElementSignatures: new Set<string>(),
    qualificationChecked: false,
    llmParseMissCount: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  sessions.set(sessionId, session);

  try {
    await page.goto(safeUrl, { waitUntil: 'domcontentloaded', timeout: 14000 });
    await page.waitForLoadState('networkidle', { timeout: 2200 }).catch(() => undefined);
    await page.waitForTimeout(550);
    appendStep(session, {
      thought:
        mode === 'portal_login'
          ? `Opened ${safeUrl} for 1-time account connection.`
          : `Opened direct job link ${safeUrl}.`,
      actionType: 'navigate',
      actionDetail: `Direct link: ${safeUrl}`,
      status: 'done',
    });

    if (mode === 'portal_login') {
      const autoRes = await attemptPortalAutoFillLogin(page, page.url(), cleanActiveEmail);
      if (autoRes.attempted) {
        appendStep(session, {
          thought: autoRes.message,
          actionType: 'auto_login',
          actionDetail: autoRes.submitted
            ? 'Auto-submitted saved credentials'
            : 'Pre-filled your active account email automatically',
          status: 'done',
        });
        await persistStorageStateSnapshot(page.context(), cleanActiveEmail);
      }
    }

    await capturePageState(session);
  } catch (err) {
    session.status = 'error';
    session.errorMessage =
      err instanceof Error ? `Could not load portal URL: ${err.message}` : 'Could not load portal URL.';
    return toSnapshot(session);
  }

  if (mode !== 'portal_login') {
    void executeAgentLoop(session).catch((err) => {
      console.error('[browserAgent] Unhandled loop error:', err);
      session.status = 'error';
      session.errorMessage = err instanceof Error ? err.message : 'Browser agent loop failed.';
      session.loopActive = false;
    });
  }

  return toSnapshot(session);
}

export function getAgentSessionSnapshot(sessionId: string): AgentSessionSnapshot {
  const session = sessions.get(sessionId);
  if (!session) {
    throw new PipelineError('Browser agent session not found or closed.', 404, 'SESSION_NOT_FOUND');
  }
  return toSnapshot(session);
}

async function ensureActivePage(session: InternalAgentSession): Promise<Page> {
  if (!session.page || session.page.isClosed()) {
    const cleanEmail = normalizeAccountEmail(session.accountEmail || session.profile?.email) || undefined;
    const context = await getPersistentBrowserContext(cleanEmail);
    const openPages = context.pages().filter((p) => !p.isClosed() && p.url() !== 'about:blank');
    if (openPages.length > 0) {
      session.page = openPages[openPages.length - 1];
    } else {
      const fresh = await context.newPage();
      const targetUrl =
        session.currentUrl && session.currentUrl !== 'about:blank'
          ? session.currentUrl
          : session.job?.sourceUrl || '';
      if (targetUrl) {
        await fresh.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => undefined);
      }
      session.page = fresh;
    }
  }
  return session.page;
}

export async function interactWithAgentSession(
  sessionId: string,
  action:
    | { type: 'click'; x: number; y: number }
    | { type: 'type'; text: string; pressEnter?: boolean; sensitive?: boolean }
    | { type: 'key'; key: string }
    | { type: 'scroll'; direction: 'up' | 'down' }
    | { type: 'back' }
    | { type: 'navigate'; url: string }
    | { type: 'upload_cv' }
): Promise<AgentSessionSnapshot> {
  const session = sessions.get(sessionId);
  if (!session) {
    throw new PipelineError('Browser agent session not found or closed.', 404, 'SESSION_NOT_FOUND');
  }

  session.stopRequested = true;
  if (session.status === 'running') {
    session.status = 'awaiting_human';
  }

  const page = await ensureActivePage(session);
  try {
    if (action.type === 'click') {
      const x = Math.max(0, Math.min(VIEWPORT.width, Math.round(Number(action.x) || 0)));
      const y = Math.max(0, Math.min(VIEWPORT.height, Math.round(Number(action.y) || 0)));

      // Inspect clicked DOM element BEFORE clicking so Master Agent learns from human clicks automatically!
      const capturedEl = await page
        .evaluate(({ px, py }) => {
          const raw = document.elementFromPoint(px, py);
          if (!raw) return null;
          const el =
            (raw.closest('button, a, input, select, textarea, label, [role="button"], [role="radio"], [role="checkbox"]') as HTMLElement) ||
            (raw as HTMLElement);
          const input = el as HTMLInputElement;
          let label = el.getAttribute('aria-label') || el.getAttribute('title') || '';
          if (!label && input.id) {
            const lbl = document.querySelector(`label[for="${CSS.escape(input.id)}"]`);
            if (lbl) label = (lbl.textContent || '').replace(/\s+/g, ' ').trim();
          }
          return {
            tag: el.tagName.toLowerCase(),
            role: (el.getAttribute('role') || '').toLowerCase(),
            text: (el.innerText || el.textContent || input.value || '').replace(/\s+/g, ' ').trim().slice(0, 100),
            label: label.slice(0, 100),
            placeholder: (input.placeholder || '').slice(0, 100),
            name: (input.name || input.id || '').slice(0, 80),
          };
        }, { px: x, py: y })
        .catch(() => null);

      if (capturedEl) {
        recordLearnedBrowserAction(session.accountEmail || undefined, {
          url: page.url() || session.currentUrl,
          pageTitle: session.pageTitle,
          tag: capturedEl.tag,
          role: capturedEl.role,
          text: capturedEl.text,
          label: capturedEl.label,
          placeholder: capturedEl.placeholder,
          name: capturedEl.name,
          actionType: 'click',
        });
      }

      const isInputTarget = capturedEl?.tag === 'input' || capturedEl?.tag === 'textarea' || capturedEl?.tag === 'select';
      const popupPromise = isInputTarget
        ? Promise.resolve(null)
        : page.context().waitForEvent('page', { timeout: session.mode === 'portal_login' ? 600 : 1400 }).catch(() => null);
      await page.mouse.click(x, y).catch(() => undefined);
      const popup = await popupPromise;
      if (popup && !popup.isClosed()) {
        await popup.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => undefined);
        if (!popup.isClosed() && popup.url() === 'about:blank') {
          await popup.waitForTimeout(450).catch(() => undefined);
        }
        if (!popup.isClosed() && popup.url() && popup.url() !== 'about:blank') {
          session.page = popup;
        }
      } else {
        await page.waitForTimeout(isInputTarget ? 80 : 250).catch(() => undefined);
      }

      const labelDesc = capturedEl?.text || capturedEl?.label || `(${x}, ${y})`;
      appendStep(session, {
        thought: `Clicked "${labelDesc}" — saved to Master Agent training memory & refreshed login cookies.`,
        actionType: 'human_click',
        actionDetail: `Learned click: "${labelDesc.slice(0, 60)}"`,
        status: 'done',
      });
    } else if (action.type === 'type') {
      const text = String(action.text || '');
      const focusedMeta = !action.sensitive
        ? await page
            .evaluate(() => {
              const el = document.activeElement as HTMLInputElement | null;
              if (!el || el.type === 'password') return null;
              return {
                tag: el.tagName.toLowerCase(),
                role: (el.getAttribute('role') || '').toLowerCase(),
                label: el.getAttribute('aria-label') || '',
                placeholder: el.placeholder || '',
                name: el.name || el.id || '',
              };
            })
            .catch(() => null)
        : null;

      if (text) {
        await page.keyboard.type(text, { delay: 0 });
      }
      if (action.pressEnter) {
        await page.keyboard.press('Enter');
        await page.waitForTimeout(450).catch(() => undefined);
      } else {
        await page.waitForTimeout(100).catch(() => undefined);
      }

      if (focusedMeta && text && !/\b(otp|code|password|pin)\b/i.test(`${focusedMeta.label} ${focusedMeta.placeholder} ${focusedMeta.name}`)) {
        recordLearnedBrowserAction(session.accountEmail || undefined, {
          url: page.url() || session.currentUrl,
          pageTitle: session.pageTitle,
          tag: focusedMeta.tag,
          role: focusedMeta.role,
          label: focusedMeta.label,
          placeholder: focusedMeta.placeholder,
          name: focusedMeta.name,
          actionType: 'type',
          sampleValue: text,
        });
      }

      appendStep(session, {
        thought: action.sensitive
          ? 'Protected password/OTP typed directly into secondary browser (never logged or stored).'
          : 'Typed text into focused field and auto-saved session.',
        actionType: 'human_type',
        actionDetail: action.sensitive ? 'Protected input entered' : `Typed "${text.slice(0, 40)}"`,
        status: 'done',
      });
    } else if (action.type === 'key') {
      const allowedKeys = new Set(['Enter', 'Tab', 'Backspace', 'Escape', 'ArrowDown', 'ArrowUp', 'PageDown', 'PageUp']);
      const safeKey = allowedKeys.has(action.key) ? action.key : 'Enter';
      await page.keyboard.press(safeKey);
      await page.waitForTimeout(300).catch(() => undefined);
    } else if (action.type === 'scroll') {
      await page.mouse.wheel(0, action.direction === 'up' ? -480 : 480);
      await page.waitForTimeout(250).catch(() => undefined);
    } else if (action.type === 'back') {
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 6000 }).catch(() => undefined);
      await page.waitForTimeout(350).catch(() => undefined);
    } else if (action.type === 'navigate') {
      const safeUrl = assertSafePublicUrl(action.url);
      await page.goto(safeUrl, { waitUntil: 'domcontentloaded', timeout: 12000 });
      await page.waitForTimeout(450).catch(() => undefined);
      appendStep(session, {
        thought: `Navigated to ${safeUrl}.`,
        actionType: 'human_navigate',
        actionDetail: safeUrl,
        status: 'done',
      });
    } else if (action.type === 'upload_cv') {
      if (!session.cvFilePath) {
        throw new PipelineError('No tailored CV PDF is attached to this session yet.', 400, 'NO_CV_FILE');
      }
      const fileInput = page.locator('input[type="file"]').first();
      await fileInput.setInputFiles(session.cvFilePath, { timeout: 4500 });
      session.cvAttached = true;
      await page.waitForTimeout(400).catch(() => undefined);
      appendStep(session, {
        thought: 'Uploaded tailored CV PDF.',
        actionType: 'upload_cv',
        actionDetail: path.basename(session.cvFilePath),
        status: 'done',
      });
    }

    await ensureActivePage(session);
    try {
      await capturePageState(session);
    } catch {
      await session.page.waitForTimeout(450).catch(() => undefined);
      await ensureActivePage(session);
      await capturePageState(session).catch(() => undefined);
    }
    await persistStorageStateSnapshot(session.page.context(), session.accountEmail || undefined).catch(() => undefined);
    return toSnapshot(session);
  } catch (err) {
    if (err instanceof PipelineError) throw err;
    const msg = err instanceof Error ? err.message : 'Browser screen interaction encountered a temporary error.';
    appendStep(session, {
      thought: `Screen interaction recovered cleanly: ${msg.slice(0, 120)}`,
      actionType: 'human_interact_recover',
      actionDetail: 'Refreshing active browser view',
      status: 'paused',
    });
    await ensureActivePage(session).catch(() => undefined);
    await capturePageState(session).catch(() => undefined);
    return toSnapshot(session);
  }
}

export async function approveAgentPendingAction(sessionId: string): Promise<AgentSessionSnapshot> {
  const session = sessions.get(sessionId);
  if (!session) {
    throw new PipelineError('Browser agent session not found or closed.', 404, 'SESSION_NOT_FOUND');
  }

  const pending = session.pendingAction;
  if (!pending || pending.type !== 'submit_application') {
    return resumeAgentSession(sessionId);
  }

  session.pendingAction = null;
  session.status = 'running';

  try {
    if (typeof pending.elementIndex === 'number') {
      const locator = session.page.locator(`[data-cadence-agent-id="${pending.elementIndex}"]`).first();
      await locator.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => undefined);
      await locator.click({ timeout: 5000 }).catch(async () => {
        await locator.click({ timeout: 2500, force: true });
      });
      await session.page.waitForTimeout(1400);
    }

    appendStep(session, {
      thought: `Permission granted. Clicked "${pending.targetElementText || 'Submit Application'}".`,
      actionType: 'approved_submit',
      actionDetail: `Submitted via "${pending.targetElementText || 'Submit'}"`,
      status: 'done',
    });

    const state = await capturePageState(session);
    await persistStorageStateSnapshot(session.page.context(), session.accountEmail || undefined);
    const confirmed =
      /\b(submitted|thank you|received|applied|success|confirmation|booked|scheduled)\b/i.test(state.visibleText);
    session.status = 'completed';
    session.finalSummary = confirmed
      ? `Application submitted on ${state.title || 'portal'} and confirmation detected.`
      : `Submit button clicked on ${state.title || 'portal'}. Verify confirmation on the live screen.`;
    return toSnapshot(session);
  } catch (err) {
    session.status = 'awaiting_human';
    session.errorMessage = err instanceof Error ? err.message : 'Could not click Submit automatically.';
    await capturePageState(session);
    return toSnapshot(session);
  }
}

export async function resumeAgentSession(
  sessionId: string,
  extraInstruction?: string,
  answers?: Array<{ elementIndex: number; value: string; label?: string }>
): Promise<AgentSessionSnapshot> {
  const session = sessions.get(sessionId);
  if (!session) {
    throw new PipelineError('Browser agent session not found or closed.', 404, 'SESSION_NOT_FOUND');
  }
  const page = await ensureActivePage(session);
  await persistStorageStateSnapshot(page.context(), session.accountEmail || undefined).catch(() => undefined);
  if (session.mode === 'portal_login') {
    await capturePageState(session).catch(() => undefined);
    return toSnapshot(session);
  }

  if (Array.isArray(answers) && answers.length > 0) {
    let appliedCount = 0;
    const summaryLabels: string[] = [];
    for (const ans of answers.slice(0, 12)) {
      const idx = Number(ans?.elementIndex);
      const val = String(ans?.value ?? '').trim();
      if (!Number.isFinite(idx) || !val) continue;
      try {
        const loc = page.locator(`[data-cadence-agent-id="${idx}"]`).first();
        const tagName = await loc.evaluate((node) => node.tagName.toLowerCase()).catch(() => 'input');
        if (tagName === 'select') {
          await loc.selectOption({ label: val }).catch(async () => {
            await loc.selectOption(val).catch(() => undefined);
          });
        } else {
          await loc.fill(val, { timeout: 2500 });
        }
        appliedCount += 1;
        const lbl = (ans.label || `Field #${idx}`).slice(0, 80);
        summaryLabels.push(lbl);
        session.filledFields = [
          ...session.filledFields.filter((f) => f.label !== lbl),
          { label: lbl, value: val.slice(0, 140) },
        ];
      } catch {
        // skip if element scrolled out of DOM
      }
    }
    if (appliedCount > 0) {
      appendStep(session, {
        thought: `Applied ${appliedCount} custom answer(s) (${summaryLabels.slice(0, 4).join(', ')}) — resuming portal submission.`,
        actionType: 'human_batch_answers',
        actionDetail: summaryLabels.slice(0, 4).join(' · '),
        status: 'done',
      });
    }
  }

  if (extraInstruction && extraInstruction.trim()) {
    session.extraInstruction = extraInstruction.trim().slice(0, 500);
  }
  if (session.stepCount >= session.maxSteps - 2) {
    session.maxSteps = Math.min(36, session.stepCount + 10);
  }
  session.pendingAction = null;
  session.errorMessage = '';
  void executeAgentLoop(session).catch((err) => {
    console.error('[browserAgent] Unhandled resume loop error:', err);
    session.status = 'error';
    session.errorMessage = err instanceof Error ? err.message : 'Browser agent loop failed.';
    session.loopActive = false;
  });
  return toSnapshot(session);
}

export async function stopAgentSession(sessionId: string): Promise<AgentSessionSnapshot> {
  const session = sessions.get(sessionId);
  if (!session) {
    throw new PipelineError('Browser agent session not found or closed.', 404, 'SESSION_NOT_FOUND');
  }
  session.stopRequested = true;
  session.status = 'stopped';
  await capturePageState(session).catch(() => undefined);
  await persistStorageStateSnapshot(session.page.context(), session.accountEmail || undefined);
  return toSnapshot(session);
}

export async function closeAgentSession(sessionId: string): Promise<{ closed: boolean }> {
  const session = sessions.get(sessionId);
  if (!session) return { closed: false };
  session.stopRequested = true;
  session.forceAborted = true;
  sessions.delete(sessionId);

  try {
    if (!session.page.isClosed()) {
      // Persist cookies + localStorage tokens to disk BEFORE closing the tab!
      await persistStorageStateSnapshot(session.page.context(), session.accountEmail || undefined);
      await session.page.close();
    }
  } catch {
    // ignore
  }

  try {
    if (session.tempDir && fs.existsSync(session.tempDir)) {
      fs.rmSync(session.tempDir, { recursive: true, force: true });
    }
  } catch {
    // ignore
  }

  return { closed: true };
}

/**
 * HARD FORCE STOP (EMERGENCY KILL):
 * Immediately aborts all running loops and forcefully destroys active tabs (preserving saved portal logins).
 */
export async function forceStopAllAgentSessions(sessionId?: string): Promise<{ killedCount: number }> {
  let killedCount = 0;
  const targets = sessionId
    ? [sessionId].filter((id) => sessions.has(id))
    : Array.from(sessions.keys());

  for (const id of targets) {
    const s = sessions.get(id);
    if (!s) continue;
    s.stopRequested = true;
    s.forceAborted = true;
    s.status = 'stopped';
    sessions.delete(id);
    killedCount += 1;
    try {
      if (!s.page.isClosed()) {
        await Promise.race([
          persistStorageStateSnapshot(s.page.context(), s.accountEmail || undefined).catch(() => undefined),
          new Promise((r) => setTimeout(r, 800)),
        ]);
        await s.page.close({ runBeforeUnload: false });
      }
    } catch {
      // ignore
    }
    try {
      if (s.tempDir && fs.existsSync(s.tempDir)) {
        fs.rmSync(s.tempDir, { recursive: true, force: true });
      }
    } catch {
      // ignore
    }
  }

  return { killedCount };
}
