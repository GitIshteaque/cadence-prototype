import fs from 'fs';
import { resolveUserSubPath } from './userIsolation.ts';

export type DiscoveryHistoryStatus = 'seen' | 'queued' | 'applied' | 'dismissed';

export interface DiscoveryHistoryEntry {
  key: string; // normalizedCompany::normalizedRole
  companyKey: string;
  roleKey: string;
  urlKey: string;
  company: string;
  title: string;
  sourceUrl: string;
  status: DiscoveryHistoryStatus;
  firstSeenAt: string;
  updatedAt: string;
}

interface DiscoveryLogFile {
  version: 1;
  entries: Record<string, DiscoveryHistoryEntry>;
  urlIndex: Record<string, string>; // urlKey -> key
}

const STATUS_PRIORITY: Record<DiscoveryHistoryStatus, number> = {
  seen: 1,
  dismissed: 2,
  queued: 3,
  applied: 4,
};

const MAX_LOG_ENTRIES = 3000;

/**
 * Normalizes a company name by stripping legal suffixes, punctuation, and extra whitespace.
 * Example: "Meowtel Inc." -> "meowtel", "2Coms Consulting Pvt. Ltd." -> "2coms consulting"
 */
export function normalizeCompanyKey(company: string): string {
  return String(company || '')
    .toLowerCase()
    .replace(/\b(private\s+limited|pvt\.?\s*ltd\.?|limited|ltd\.?|inc\.?|llc\.?|llp\.?|corp\.?|corporation|co\.?)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalizes a role title while preserving distinct roles at the same company.
 * Example: "Community Specialist (Remote)" -> "community specialist"
 *          "Customer Support" -> "customer support" (distinct!)
 */
export function normalizeRoleKey(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/\((urgent|immediate|remote|hybrid|onsite|wfh|hiring now|walk-?in|direct local outreach)\)/gi, ' ')
    .replace(/\[(urgent|immediate|remote|hybrid|onsite|wfh)\]/gi, ' ')
    .replace(/[^a-z0-9+#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Canonicalizes a job posting URL by stripping tracking query params and fragments.
 */
export function normalizeJobUrlKey(rawUrl?: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const keepParams = new URLSearchParams();
    parsed.searchParams.forEach((val, key) => {
      const k = key.toLowerCase();
      if (
        !k.startsWith('utm_') &&
        !['ref', 'trk', 'trackingid', 'refid', 'src', 'source', 'fbclid', 'gclid', 'sid', 'xp'].includes(k)
      ) {
        keepParams.set(key, val);
      }
    });
    const qs = keepParams.toString();
    const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${parsed.origin.toLowerCase()}${cleanPath.toLowerCase()}${qs ? `?${qs}` : ''}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

export function buildCompanyRoleKey(company: string, title: string): string {
  const c = normalizeCompanyKey(company);
  const r = normalizeRoleKey(title);
  if (!c || !r) return '';
  return `${c}::${r}`;
}

function getLogFilePath(accountEmail?: string | null): string {
  return resolveUserSubPath(accountEmail, 'discovery-log.json');
}

function readLog(accountEmail?: string | null): DiscoveryLogFile {
  try {
    const filePath = getLogFilePath(accountEmail);
    if (!fs.existsSync(filePath)) {
      return { version: 1, entries: {}, urlIndex: {} };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<DiscoveryLogFile>;
    return {
      version: 1,
      entries: parsed?.entries && typeof parsed.entries === 'object' ? parsed.entries : {},
      urlIndex: parsed?.urlIndex && typeof parsed.urlIndex === 'object' ? parsed.urlIndex : {},
    };
  } catch {
    return { version: 1, entries: {}, urlIndex: {} };
  }
}

function writeLog(accountEmail: string | null | undefined, log: DiscoveryLogFile): void {
  const keys = Object.keys(log.entries);
  if (keys.length > MAX_LOG_ENTRIES) {
    // Keep all applied/queued entries first, trim oldest seen/dismissed entries
    const sorted = keys
      .map((k) => log.entries[k])
      .sort((a, b) => {
        const prioDiff = STATUS_PRIORITY[b.status] - STATUS_PRIORITY[a.status];
        if (prioDiff !== 0) return prioDiff;
        return b.updatedAt.localeCompare(a.updatedAt);
      })
      .slice(0, MAX_LOG_ENTRIES);

    const nextEntries: Record<string, DiscoveryHistoryEntry> = {};
    const nextUrlIndex: Record<string, string> = {};
    for (const entry of sorted) {
      nextEntries[entry.key] = entry;
      if (entry.urlKey) nextUrlIndex[entry.urlKey] = entry.key;
    }
    log.entries = nextEntries;
    log.urlIndex = nextUrlIndex;
  }

  const filePath = getLogFilePath(accountEmail);
  fs.writeFileSync(filePath, JSON.stringify(log, null, 2), { mode: 0o600 });
}

/**
 * Records a batch of jobs into the user's persistent discovery & application log.
 * Higher-priority statuses (applied > queued > dismissed > seen) are never overwritten by lower ones.
 */
export function recordDiscoveryHistoryBatch(
  accountEmail: string | null | undefined,
  items: Array<{ company: string; title: string; sourceUrl?: string }>,
  status: DiscoveryHistoryStatus
): { recorded: number; totalEntries: number } {
  if (!Array.isArray(items) || items.length === 0) {
    const existing = readLog(accountEmail);
    return { recorded: 0, totalEntries: Object.keys(existing.entries).length };
  }

  const log = readLog(accountEmail);
  const now = new Date().toISOString();
  let recorded = 0;

  for (const item of items) {
    const companyKey = normalizeCompanyKey(item.company);
    const roleKey = normalizeRoleKey(item.title);
    const urlKey = normalizeJobUrlKey(item.sourceUrl);
    const key = companyKey && roleKey ? `${companyKey}::${roleKey}` : urlKey ? `url::${urlKey}` : '';
    if (!key) continue;

    const existing = log.entries[key];
    const nextStatus =
      existing && STATUS_PRIORITY[existing.status] > STATUS_PRIORITY[status]
        ? existing.status
        : status;

    log.entries[key] = {
      key,
      companyKey,
      roleKey,
      urlKey: urlKey || existing?.urlKey || '',
      company: String(item.company || existing?.company || '').slice(0, 180),
      title: String(item.title || existing?.title || '').slice(0, 240),
      sourceUrl: String(item.sourceUrl || existing?.sourceUrl || '').slice(0, 1000),
      status: nextStatus,
      firstSeenAt: existing?.firstSeenAt || now,
      updatedAt: now,
    };

    if (urlKey) {
      log.urlIndex[urlKey] = key;
    }
    recorded += 1;
  }

  writeLog(accountEmail, log);
  return { recorded, totalEntries: Object.keys(log.entries).length };
}

/**
 * Checks whether a specific (company, role) or URL is already in the user's persistent log.
 * Notice: Same company with a DIFFERENT role (e.g. Meowtel — Customer Support vs Meowtel — Community Specialist)
 * produces a different key and returns FALSE (allowed through cleanly!).
 */
export function isJobInDiscoveryHistory(
  accountEmail: string | null | undefined,
  item: { company: string; title: string; sourceUrl?: string }
): boolean {
  const log = readLog(accountEmail);
  const key = buildCompanyRoleKey(item.company, item.title);
  if (key && log.entries[key]) return true;
  const urlKey = normalizeJobUrlKey(item.sourceUrl);
  if (urlKey && log.urlIndex[urlKey]) return true;
  return false;
}

/**
 * Builds a fast Set of all normalized company::role keys AND canonical URLs in the user's history log.
 */
export function getDiscoveryHistoryExcludeSet(accountEmail?: string | null): Set<string> {
  const log = readLog(accountEmail);
  const set = new Set<string>();
  for (const entry of Object.values(log.entries)) {
    if (entry.key) set.add(entry.key);
    // Also add raw lowercase company::title for compatibility with older scrapers
    if (entry.company && entry.title) {
      set.add(
        `${entry.company.toLowerCase().replace(/\s+/g, ' ').trim()}::${entry.title.toLowerCase().replace(/\s+/g, ' ').trim()}`
      );
    }
    if (entry.urlKey) set.add(entry.urlKey);
    if (entry.sourceUrl) set.add(entry.sourceUrl.trim().toLowerCase());
  }
  return set;
}

export function getDiscoveryHistorySummary(accountEmail?: string | null): {
  total: number;
  counts: Record<DiscoveryHistoryStatus, number>;
  recent: DiscoveryHistoryEntry[];
} {
  const log = readLog(accountEmail);
  const entries = Object.values(log.entries);
  const counts: Record<DiscoveryHistoryStatus, number> = {
    seen: 0,
    queued: 0,
    applied: 0,
    dismissed: 0,
  };
  for (const e of entries) {
    counts[e.status] = (counts[e.status] || 0) + 1;
  }
  const recent = entries
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 60);
  return { total: entries.length, counts, recent };
}

export function clearDiscoveryHistory(
  accountEmail?: string | null,
  scope: 'seen_only' | 'all' = 'seen_only'
): { cleared: number; remaining: number } {
  const log = readLog(accountEmail);
  const before = Object.keys(log.entries).length;
  if (scope === 'all') {
    writeLog(accountEmail, { version: 1, entries: {}, urlIndex: {} });
    return { cleared: before, remaining: 0 };
  }

  // Keep applied & queued jobs permanently, only reset seen & dismissed entries
  const nextEntries: Record<string, DiscoveryHistoryEntry> = {};
  const nextUrlIndex: Record<string, string> = {};
  for (const entry of Object.values(log.entries)) {
    if (entry.status === 'applied' || entry.status === 'queued') {
      nextEntries[entry.key] = entry;
      if (entry.urlKey) nextUrlIndex[entry.urlKey] = entry.key;
    }
  }
  writeLog(accountEmail, { version: 1, entries: nextEntries, urlIndex: nextUrlIndex });
  const remaining = Object.keys(nextEntries).length;
  return { cleared: Math.max(0, before - remaining), remaining };
}
