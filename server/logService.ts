import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { resolveUserSubPath } from './userIsolation.ts';

export type BackendLogCategory =
  | 'portal_apply'
  | 'email_dispatch'
  | 'qualification'
  | 'safety_skip'
  | 'master_agent'
  | 'browser_error'
  | 'system';

export type BackendLogLevel = 'info' | 'success' | 'warning' | 'error';

export type BackendPortalStatus = 'applied' | 'bypassed' | 'skipped' | 'failed' | 'none';
export type BackendEmailStatus = 'sent' | 'failed' | 'not_found' | 'skipped' | 'none';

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
  portalStatus: BackendPortalStatus;
  emailStatus: BackendEmailStatus;
  emailFrom?: string;
  emailTo?: string;
  emailMessageId?: string;
  summary: string;
  backendDetail: string;
}

const MAX_LOG_ENTRIES = 500;

function getLogFilePath(accountEmail?: string | null): string {
  return resolveUserSubPath(accountEmail, 'application-logs.json');
}

function readLogsFromDisk(accountEmail?: string | null): BackendLogEntry[] {
  const filePath = getLogFilePath(accountEmail);
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_LOG_ENTRIES) as BackendLogEntry[];
  } catch {
    return [];
  }
}

function writeLogsToDisk(accountEmail: string | null | undefined, entries: BackendLogEntry[]): void {
  const filePath = getLogFilePath(accountEmail);
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(filePath, JSON.stringify(entries.slice(0, MAX_LOG_ENTRIES), null, 2), 'utf8');
}

export function appendBackendLog(
  accountEmail: string | null | undefined,
  input: Omit<BackendLogEntry, 'id' | 'timestamp'> & { timestamp?: string }
): BackendLogEntry {
  const entry: BackendLogEntry = {
    id: `log-${crypto.randomBytes(5).toString('hex')}`,
    timestamp: input.timestamp || new Date().toISOString(),
    runId: input.runId ? String(input.runId).slice(0, 60) : undefined,
    category: input.category || 'system',
    level: input.level || 'info',
    company: String(input.company || 'System').slice(0, 140),
    title: String(input.title || 'Application Event').slice(0, 160),
    portal: String(input.portal || 'System').slice(0, 80),
    url: input.url ? String(input.url).slice(0, 500) : undefined,
    portalStatus: input.portalStatus || 'none',
    emailStatus: input.emailStatus || 'none',
    emailFrom: input.emailFrom ? String(input.emailFrom).slice(0, 160) : undefined,
    emailTo: input.emailTo ? String(input.emailTo).slice(0, 160) : undefined,
    emailMessageId: input.emailMessageId ? String(input.emailMessageId).slice(0, 200) : undefined,
    summary: String(input.summary || '').slice(0, 500),
    backendDetail: String(input.backendDetail || '').slice(0, 3000),
  };

  const existing = readLogsFromDisk(accountEmail);
  const next = [entry, ...existing].slice(0, MAX_LOG_ENTRIES);
  writeLogsToDisk(accountEmail, next);
  return entry;
}

export function getBackendLogs(
  accountEmail?: string | null,
  options?: { limit?: number; level?: string; category?: string }
): {
  logs: BackendLogEntry[];
  counts: {
    total: number;
    success: number;
    warning: number;
    error: number;
    emailsSent: number;
    portalsApplied: number;
  };
} {
  const all = readLogsFromDisk(accountEmail);
  const counts = {
    total: all.length,
    success: all.filter((l) => l.level === 'success').length,
    warning: all.filter((l) => l.level === 'warning').length,
    error: all.filter((l) => l.level === 'error').length,
    emailsSent: all.filter((l) => l.emailStatus === 'sent').length,
    portalsApplied: all.filter((l) => l.portalStatus === 'applied').length,
  };

  let filtered = all;
  if (options?.level && options.level !== 'all') {
    filtered = filtered.filter((l) => l.level === options.level);
  }
  if (options?.category && options.category !== 'all') {
    filtered = filtered.filter((l) => l.category === options.category);
  }
  const limit = Math.min(MAX_LOG_ENTRIES, Math.max(1, Number(options?.limit) || 250));
  return { logs: filtered.slice(0, limit), counts };
}

export function clearBackendLogs(accountEmail?: string | null): { cleared: number } {
  const existing = readLogsFromDisk(accountEmail);
  writeLogsToDisk(accountEmail, []);
  return { cleared: existing.length };
}

function escapeCsvCell(raw: string): string {
  const s = String(raw || '').replace(/\r?\n/g, ' ');
  return `"${s.replace(/"/g, '""')}"`;
}

export function formatBackendLogsForDownload(
  accountEmail: string | null | undefined,
  format: 'txt' | 'csv' | 'json'
): { content: string; contentType: string; filename: string } {
  const { logs } = getBackendLogs(accountEmail, { limit: MAX_LOG_ENTRIES });
  const dateStamp = new Date().toISOString().slice(0, 10);

  if (format === 'json') {
    return {
      content: JSON.stringify({ exportedAt: new Date().toISOString(), count: logs.length, logs }, null, 2),
      contentType: 'application/json; charset=utf-8',
      filename: `ai-career-logs-${dateStamp}.json`,
    };
  }

  if (format === 'csv') {
    const header = [
      'Timestamp',
      'Level',
      'Category',
      'Company',
      'Role',
      'Portal',
      'Portal Status',
      'Email Status',
      'Email From',
      'Email To',
      'Message ID',
      'Summary',
      'Backend Detail',
      'URL',
    ].join(',');
    const rows = logs.map((l) =>
      [
        l.timestamp,
        l.level,
        l.category,
        l.company,
        l.title,
        l.portal,
        l.portalStatus,
        l.emailStatus,
        l.emailFrom || '',
        l.emailTo || '',
        l.emailMessageId || '',
        l.summary,
        l.backendDetail,
        l.url || '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
    return {
      content: [header, ...rows].join('\n'),
      contentType: 'text/csv; charset=utf-8',
      filename: `ai-career-logs-${dateStamp}.csv`,
    };
  }

  const lines: string[] = [
    `A&I Career Consultancy — Server Application & Backend Logs`,
    `Exported: ${new Date().toISOString()} | Total Entries: ${logs.length}`,
    '='.repeat(78),
    '',
  ];
  for (const l of logs) {
    lines.push(`[${l.timestamp}] [${l.level.toUpperCase()}] [${l.category}] ${l.company} — ${l.title}`);
    lines.push(`  Portal: ${l.portal} (status: ${l.portalStatus}) | URL: ${l.url || 'N/A'}`);
    lines.push(
      `  Email: status=${l.emailStatus}${l.emailFrom ? ` from=${l.emailFrom}` : ''}${l.emailTo ? ` to=${l.emailTo}` : ''}${l.emailMessageId ? ` msgId=${l.emailMessageId}` : ''}`
    );
    lines.push(`  Summary: ${l.summary}`);
    if (l.backendDetail) {
      lines.push(`  Backend Detail: ${l.backendDetail}`);
    }
    lines.push('');
  }
  return {
    content: lines.join('\n'),
    contentType: 'text/plain; charset=utf-8',
    filename: `ai-career-logs-${dateStamp}.txt`,
  };
}
