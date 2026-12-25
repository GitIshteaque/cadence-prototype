import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import type { PortalLoginKey } from './browserAgentService.ts';
import { resolveUserStorageDir, resolveUserSubPath } from './userIsolation.ts';

export interface StoredPortalCredential {
  identifier: string;
  password: string;
  updatedAt: string;
}

export interface PortalCredentialSummary {
  hasSavedCredentials: boolean;
  savedIdentifierMasked: string;
  hasSavedPassword: boolean;
}

type VaultMap = Partial<Record<PortalLoginKey, StoredPortalCredential>>;

interface EncryptedEnvelope {
  v: 1;
  iv: string;
  tag: string;
  data: string;
}

const ALLOWED_PORTAL_KEYS: ReadonlySet<PortalLoginKey> = new Set([
  'google',
  'linkedin',
  'naukri',
  'shine',
  'apna',
  'internshala',
]);

export function isValidPortalKey(raw: unknown): raw is PortalLoginKey {
  return typeof raw === 'string' && ALLOWED_PORTAL_KEYS.has(raw as PortalLoginKey);
}

function getVaultFilePath(accountEmail?: string | null): string {
  return resolveUserSubPath(accountEmail, 'portal-vault.enc.json');
}

function getKeyFilePath(accountEmail?: string | null): string {
  return resolveUserSubPath(accountEmail, '.vault.key');
}

function getEncryptionKey(accountEmail?: string | null): Buffer {
  const envKey = (process.env.VAULT_ENCRYPTION_KEY || '').trim();
  if (envKey.length >= 8) {
    return crypto
      .createHash('sha256')
      .update(`${envKey}:${(accountEmail || 'default').toLowerCase()}`, 'utf8')
      .digest();
  }
  try {
    const keyFile = getKeyFilePath(accountEmail);
    if (fs.existsSync(keyFile)) {
      const hex = fs.readFileSync(keyFile, 'utf8').trim();
      if (/^[a-f0-9]{64}$/i.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
    const generated = crypto.randomBytes(32);
    resolveUserStorageDir(accountEmail);
    fs.writeFileSync(keyFile, generated.toString('hex'), { mode: 0o600 });
    return generated;
  } catch {
    return crypto
      .createHash('sha256')
      .update(`${process.cwd()}:${os.hostname()}:${(accountEmail || 'default').toLowerCase()}`, 'utf8')
      .digest();
  }
}

function readVault(accountEmail?: string | null): VaultMap {
  try {
    const vaultFile = getVaultFilePath(accountEmail);
    if (!fs.existsSync(vaultFile)) return {};
    const raw = fs.readFileSync(vaultFile, 'utf8');
    const env = JSON.parse(raw) as EncryptedEnvelope;
    if (!env || env.v !== 1 || !env.iv || !env.tag || !env.data) return {};
    const key = getEncryptionKey(accountEmail);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(env.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(env.tag, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(env.data, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    const parsed = JSON.parse(decrypted) as VaultMap;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeVault(accountEmail: string | null | undefined, map: VaultMap): void {
  resolveUserStorageDir(accountEmail);
  const vaultFile = getVaultFilePath(accountEmail);
  const key = getEncryptionKey(accountEmail);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(map), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  const envelope: EncryptedEnvelope = {
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  };
  fs.writeFileSync(vaultFile, JSON.stringify(envelope), { mode: 0o600 });
}

export function maskIdentifier(identifier: string): string {
  const clean = (identifier || '').trim();
  if (!clean) return '';
  if (clean.includes('@')) {
    const [local, domain] = clean.split('@');
    if (!local || !domain) return '***';
    const prefix = local.slice(0, Math.min(3, local.length));
    return `${prefix}***@${domain}`;
  }
  if (clean.length <= 4) return '****';
  return `${clean.slice(0, 2)}***${clean.slice(-3)}`;
}

export function savePortalCredential(params: {
  portalKey: PortalLoginKey;
  identifier: string;
  password?: string;
  accountEmail?: string;
}): PortalCredentialSummary {
  const identifier = String(params.identifier || '').trim().slice(0, 254);
  const incomingPassword = typeof params.password === 'string' ? params.password.slice(0, 256) : '';
  const vault = readVault(params.accountEmail);
  const existing = vault[params.portalKey];

  const finalPassword = incomingPassword.length > 0 ? incomingPassword : existing?.password || '';
  if (!identifier && !finalPassword) {
    delete vault[params.portalKey];
  } else {
    vault[params.portalKey] = {
      identifier: identifier || existing?.identifier || '',
      password: finalPassword,
      updatedAt: new Date().toISOString(),
    };
  }
  writeVault(params.accountEmail, vault);
  return getPortalCredentialSummary(params.portalKey, params.accountEmail);
}

/**
 * Server-only internal credential reader used strictly by Playwright auto-sign-in.
 * NEVER return this object in HTTP responses or include passwords in LLM prompts/logs.
 */
export function getPortalCredentialRaw(
  portalKey: PortalLoginKey,
  accountEmail?: string
): StoredPortalCredential | null {
  const vault = readVault(accountEmail);
  const entry = vault[portalKey];
  if (!entry || (!entry.identifier && !entry.password)) return null;
  return entry;
}

export function getPortalCredentialSummary(
  portalKey: PortalLoginKey,
  accountEmail?: string
): PortalCredentialSummary {
  const entry = getPortalCredentialRaw(portalKey, accountEmail);
  if (!entry) {
    return {
      hasSavedCredentials: false,
      savedIdentifierMasked: '',
      hasSavedPassword: false,
    };
  }
  return {
    hasSavedCredentials: Boolean(entry.identifier || entry.password),
    savedIdentifierMasked: maskIdentifier(entry.identifier),
    hasSavedPassword: Boolean(entry.password),
  };
}

export function deletePortalCredential(
  portalKey: PortalLoginKey,
  accountEmail?: string
): { deleted: boolean } {
  const vault = readVault(accountEmail);
  if (vault[portalKey]) {
    delete vault[portalKey];
    writeVault(accountEmail, vault);
    return { deleted: true };
  }
  return { deleted: false };
}

export function clearAllPortalCredentials(accountEmail?: string): { cleared: boolean } {
  try {
    const vaultFile = getVaultFilePath(accountEmail);
    if (fs.existsSync(vaultFile)) {
      fs.unlinkSync(vaultFile);
    }
    return { cleared: true };
  } catch {
    return { cleared: false };
  }
}
