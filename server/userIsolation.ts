import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Strict per-user storage isolation helper.
 * Ensures every signed-in Google account gets its own completely separate
 * browser profile, saved cookies, encrypted credential vault, and discovery history log.
 */

const USER_DATA_ROOT = (() => {
  const preferred = path.resolve(process.cwd(), '.cadence-user-data');
  try {
    fs.mkdirSync(preferred, { recursive: true });
    return preferred;
  } catch {
    const fallback = path.resolve(os.tmpdir(), 'cadence-user-data');
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }
})();

export function normalizeAccountEmail(email?: string | null): string {
  const clean = String(email || '')
    .trim()
    .toLowerCase()
    .slice(0, 254);
  if (!clean || !clean.includes('@')) return '';
  return clean;
}

export function getUserNamespaceHash(accountEmail?: string | null): string {
  const normalized = normalizeAccountEmail(accountEmail);
  if (!normalized) return 'guest-default';
  return crypto.createHash('sha256').update(`ai-career-user:${normalized}`, 'utf8').digest('hex').slice(0, 24);
}

/**
 * Returns a strictly confined directory path inside USER_DATA_ROOT for the active user.
 */
export function resolveUserStorageDir(accountEmail?: string | null): string {
  const hash = getUserNamespaceHash(accountEmail);
  const candidate = path.resolve(USER_DATA_ROOT, hash);
  // Strict path confinement check
  if (!candidate.startsWith(USER_DATA_ROOT + path.sep) && candidate !== USER_DATA_ROOT) {
    throw new Error('Invalid user storage namespace.');
  }
  fs.mkdirSync(candidate, { recursive: true });
  return candidate;
}

export function resolveUserSubPath(accountEmail: string | null | undefined, ...segments: string[]): string {
  const userDir = resolveUserStorageDir(accountEmail);
  const resolved = path.resolve(userDir, ...segments);
  if (!resolved.startsWith(userDir + path.sep) && resolved !== userDir) {
    throw new Error('Invalid storage subpath.');
  }
  return resolved;
}
