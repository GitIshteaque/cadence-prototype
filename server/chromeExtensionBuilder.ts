import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import { normalizeAccountEmail } from './userIsolation.ts';

// Persistent HMAC secret so 7-day user-bound Sync Pairing Codes survive dev server restarts
const SYNC_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
let cachedSyncSecret: Buffer | null = null;

function getSyncSigningSecret(): Buffer {
  if (cachedSyncSecret) return cachedSyncSecret;
  const envSecret = (process.env.PORTAL_VAULT_SECRET || process.env.SYNC_TOKEN_SECRET || '').trim();
  if (envSecret.length >= 16) {
    cachedSyncSecret = crypto.createHash('sha256').update(`ai-career-sync:${envSecret}`).digest();
    return cachedSyncSecret;
  }
  const secretDir = path.resolve(process.cwd(), '.cadence-user-data');
  const secretFile = path.join(secretDir, '.sync-token-secret');
  try {
    fs.mkdirSync(secretDir, { recursive: true, mode: 0o700 });
    if (fs.existsSync(secretFile)) {
      const hex = fs.readFileSync(secretFile, 'utf8').trim();
      if (hex.length >= 32) {
        cachedSyncSecret = Buffer.from(hex, 'hex');
        return cachedSyncSecret;
      }
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(secretFile, generated.toString('hex'), { mode: 0o600 });
    cachedSyncSecret = generated;
    return cachedSyncSecret;
  } catch {
    cachedSyncSecret = crypto.randomBytes(32);
    return cachedSyncSecret;
  }
}

export function issueSyncPairingToken(accountEmail = ''): { token: string; expiresAt: number } {
  const cleanEmail = normalizeAccountEmail(accountEmail);
  const expiresAt = Date.now() + SYNC_TOKEN_TTL_MS;
  const payload = {
    e: cleanEmail,
    exp: expiresAt,
    n: crypto.randomBytes(8).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSyncSigningSecret())
    .update(payloadB64)
    .digest('base64url');
  return {
    token: `${payloadB64}.${sig}`,
    expiresAt,
  };
}

export function verifySyncPairingToken(candidate: string): { valid: boolean; accountEmail?: string } {
  const trimmed = (candidate || '').trim();
  if (!trimmed || trimmed.length < 24 || trimmed.length > 512) {
    return { valid: false };
  }
  const parts = trimmed.split('.');
  if (parts.length !== 2) return { valid: false };
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return { valid: false };

  const expectedSig = crypto
    .createHmac('sha256', getSyncSigningSecret())
    .update(payloadB64)
    .digest('base64url');

  const candBuf = Buffer.from(sigB64, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (candBuf.length !== expBuf.length || !crypto.timingSafeEqual(candBuf, expBuf)) {
    return { valid: false };
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      e?: string;
      exp?: number;
    };
    if (typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) {
      return { valid: false };
    }
    return {
      valid: true,
      accountEmail: normalizeAccountEmail(parsed.e || ''),
    };
  } catch {
    return { valid: false };
  }
}

export async function buildChromeCompanionExtensionZip(params: {
  appOrigin: string;
  syncToken: string;
  accountEmail?: string;
}): Promise<Buffer> {
  const cleanOrigin = params.appOrigin.replace(/\/+$/, '');
  const accountEmail = normalizeAccountEmail(params.accountEmail || '');

  const hostPermissions = Array.from(
    new Set([
      `${cleanOrigin}/*`,
      'https://*.run.app/*',
      'http://localhost:*/*',
      'http://127.0.0.1:*/*',
      'https://google.com/*',
      'https://*.google.com/*',
      'https://linkedin.com/*',
      'https://*.linkedin.com/*',
      'https://naukri.com/*',
      'https://*.naukri.com/*',
      'https://internshala.com/*',
      'https://*.internshala.com/*',
      'https://apna.co/*',
      'https://*.apna.co/*',
      'https://shine.com/*',
      'https://*.shine.com/*',
    ])
  );

  const manifest = {
    manifest_version: 3,
    name: 'A&I Career Consultancy — Chrome Sync',
    version: '2.1.0',
    description:
      'One-click sync of your real signed-in Chrome job portals (Google, LinkedIn, Naukri, Apna, Internshala, Shine) strictly for your active A&I account.',
    permissions: ['cookies', 'tabs', 'scripting', 'storage'],
    host_permissions: hostPermissions,
    action: {
      default_title: 'Sync My Chrome Portals to A&I',
      default_popup: 'popup.html',
    },
  };

  const config = {
    appOrigin: cleanOrigin,
    syncToken: params.syncToken,
    accountEmail,
  };

  const popupHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>A&amp;I Chrome Sync</title>
  <style>
    * { box-sizing: border-box; }
    body {
      width: 364px;
      margin: 0;
      padding: 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0b1120;
      color: #f8fafc;
      font-size: 12px;
    }
    .header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
    h1 { font-size: 14px; margin: 0; font-weight: 700; letter-spacing: -0.01em; }
    .ver { font-size: 10px; color: #38bdf8; font-weight: 600; }
    .account-bar {
      font-size: 11px; color: #cbd5e1; background: #162033; border: 1px solid #26354d;
      border-radius: 6px; padding: 7px 10px; margin-bottom: 12px; line-height: 1.4;
    }
    .account-bar strong { color: #f8fafc; }
    .account-bar .warn { color: #fbbf24; display: block; margin-top: 2px; }
    .sub { color: #94a3b8; font-size: 11px; line-height: 1.45; margin: 0 0 12px 0; }
    .list { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
    .row {
      display: flex; align-items: center; justify-content: space-between;
      padding: 8px 10px; background: #131c2e; border: 1px solid #233047; border-radius: 7px;
    }
    .row.detected { border-color: #166534; background: #0d1f1a; }
    .row-left { display: flex; align-items: center; gap: 8px; cursor: pointer; font-weight: 500; }
    .row-right { display: flex; align-items: center; gap: 6px; }
    .dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }
    .dot.on { background: #34d399; }
    .dot.off { background: #475569; }
    .state-txt { font-size: 10px; color: #94a3b8; }
    .state-txt.on { color: #6ee7b7; font-weight: 600; }
    .open-btn {
      font-size: 10px; color: #38bdf8; background: transparent; border: 1px solid #2b3b55;
      border-radius: 5px; padding: 3px 7px; cursor: pointer;
    }
    .open-btn:hover { background: #1e293b; }
    .primary {
      width: 100%; padding: 10px 12px; border: none; border-radius: 7px;
      background: #0ea5e9; color: #ffffff; font-weight: 600; font-size: 12.5px; cursor: pointer;
    }
    .primary:hover { background: #0284c7; }
    .primary:disabled { opacity: 0.55; cursor: not-allowed; }
    .advanced-toggle {
      margin-top: 10px; background: none; border: none; color: #64748b;
      font-size: 10.5px; cursor: pointer; padding: 0; text-decoration: underline;
    }
    .field { margin-top: 8px; display: none; }
    .field.open { display: block; }
    .field label { display: block; font-size: 10px; color: #94a3b8; margin: 6px 0 4px 0; }
    .field input {
      width: 100%; padding: 6px 8px; border-radius: 5px; border: 1px solid #334155;
      background: #020617; color: #f8fafc; font-size: 11px; font-family: monospace;
    }
    .status {
      margin-top: 10px; padding: 9px 10px; border-radius: 6px; font-size: 11px; line-height: 1.45;
      display: none;
    }
    .status.ok { display: block; background: #052e16; border: 1px solid #166534; color: #86efac; }
    .status.err { display: block; background: #450a0a; border: 1px solid #991b1b; color: #fca5a5; }
  </style>
</head>
<body>
  <div class="header">
    <h1>A&amp;I Chrome Sync</h1>
    <span class="ver">v2.1</span>
  </div>
  <div class="account-bar" id="accountBar">Checking linked account...</div>
  <p class="sub">Green portals are already signed in on this Chrome browser. Click Sync once to connect them to A&amp;I.</p>

  <div class="list" id="portalList"></div>

  <button class="primary" id="syncBtn">Sync Selected Portals Now</button>
  <div class="status" id="statusBox"></div>

  <button class="advanced-toggle" id="toggleCodeBtn" type="button">Change Sync Code or App URL</button>
  <div class="field" id="codeField">
    <label for="tokenInput">Sync Code from A&amp;I Settings (Valid 7 days)</label>
    <input id="tokenInput" type="text" placeholder="Paste fresh Sync Code" />
    <label for="originInput">A&amp;I App URL (auto-detected if tab is open)</label>
    <input id="originInput" type="text" placeholder="https://..." />
  </div>

  <script src="popup.js"></script>
</body>
</html>
`;

  const popupJs = `const PORTALS = [
  {
    key: 'google',
    name: 'Google / Gmail',
    domain: 'google.com',
    loginUrl: 'https://accounts.google.com/',
    extraUrls: ['https://www.google.com/', 'https://mail.google.com/'],
    authCookies: ['SID', 'HSID', 'SSID', 'APISID', 'SAPISID', '__Secure-1PSID', '__Secure-3PSID'],
    optional: false,
  },
  {
    key: 'linkedin',
    name: 'LinkedIn',
    domain: 'linkedin.com',
    loginUrl: 'https://www.linkedin.com/feed/',
    extraUrls: ['https://linkedin.com/', 'https://www.linkedin.com/jobs/'],
    authCookies: ['li_at', 'li_rm'],
    optional: false,
  },
  {
    key: 'naukri',
    name: 'Naukri.com',
    domain: 'naukri.com',
    loginUrl: 'https://www.naukri.com/mnjuser/homepage',
    extraUrls: ['https://www.naukri.com/', 'https://login.naukri.com/'],
    authCookies: ['nauk_at', 'MYNAUKRI', 'NK_SSID', '_t_ds', 'info'],
    optional: false,
  },
  {
    key: 'apna',
    name: 'Apna.co',
    domain: 'apna.co',
    loginUrl: 'https://apna.co/',
    extraUrls: ['https://www.apna.co/', 'https://apna.co/jobs'],
    authCookies: ['access_token', 'auth_token', 'token', 'refresh_token', 'apna_session', 'apna_user'],
    optional: false,
  },
  {
    key: 'internshala',
    name: 'Internshala',
    domain: 'internshala.com',
    loginUrl: 'https://internshala.com/student/dashboard',
    extraUrls: ['https://internshala.com/', 'https://www.internshala.com/'],
    authCookies: ['PHPSESSID', 'session', 'is_logged_in', 'remember_web'],
    optional: false,
  },
  {
    key: 'shine',
    name: 'Shine.com',
    domain: 'shine.com',
    loginUrl: 'https://www.shine.com/myshine/mydashboard/',
    extraUrls: ['https://www.shine.com/'],
    authCookies: ['sessionid', 'shine_auth', 'user_id', 'logged_in', 'token'],
    optional: true,
  },
];

let appConfig = { appOrigin: '', syncToken: '', accountEmail: '' };
const detectedMap = {};

function showStatus(msg, isError) {
  const el = document.getElementById('statusBox');
  el.textContent = msg;
  el.className = 'status ' + (isError ? 'err' : 'ok');
}

function decodeSyncTokenPayload(token) {
  try {
    const trimmed = String(token || '').trim();
    const parts = trimmed.split('.');
    if (parts.length !== 2 || !parts[0]) return null;
    const b64 = parts[0].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const jsonStr = atob(b64 + pad);
    const parsed = JSON.parse(jsonStr);
    return {
      email: typeof parsed.e === 'string' ? parsed.e.trim().toLowerCase() : '',
      exp: typeof parsed.exp === 'number' ? parsed.exp : 0,
    };
  } catch {
    return null;
  }
}

function updateAccountBar(token) {
  const bar = document.getElementById('accountBar');
  const decoded = decodeSyncTokenPayload(token);
  const email = (decoded && decoded.email) || appConfig.accountEmail || '';
  const expired = decoded && decoded.exp > 0 && decoded.exp <= Date.now();
  bar.textContent = '';

  if (email) {
    const prefix = document.createTextNode('Linked strictly to: ');
    const strong = document.createElement('strong');
    strong.textContent = email;
    bar.appendChild(prefix);
    bar.appendChild(strong);
  } else {
    bar.textContent = 'Ready to link your Chrome portals to A&I Career Consultancy.';
  }

  if (expired) {
    const warn = document.createElement('span');
    warn.className = 'warn';
    warn.textContent = 'Sync Code expired — open A&I Settings and paste a fresh 7-Day Sync Code below.';
    bar.appendChild(warn);
  }
}

async function getAllCookiesForPortal(portal) {
  const seen = new Map();
  const addList = (list) => {
    for (const c of list || []) {
      const key = (c.domain || '') + '|' + (c.path || '/') + '|' + c.name;
      if (!seen.has(key)) seen.set(key, c);
    }
  };
  try {
    addList(await chrome.cookies.getAll({ domain: portal.domain }));
  } catch {}
  const urls = [portal.loginUrl, 'https://' + portal.domain + '/', ...(portal.extraUrls || [])];
  for (const url of urls) {
    try {
      addList(await chrome.cookies.getAll({ url }));
    } catch {}
  }
  return Array.from(seen.values());
}

async function detectLoggedInPortals() {
  for (const p of PORTALS) {
    try {
      const domainCookies = await getAllCookiesForPortal(p);
      const isSignedIn = domainCookies.some((c) => {
        if (!c.value || c.value.length < 3) return false;
        const nameLower = c.name.toLowerCase();
        return p.authCookies.some((ac) => {
          const acLower = ac.toLowerCase();
          return nameLower === acLower || nameLower.includes(acLower);
        });
      });
      detectedMap[p.key] = isSignedIn;
    } catch {
      detectedMap[p.key] = false;
    }
  }
}

function renderPortals() {
  const container = document.getElementById('portalList');
  container.innerHTML = '';
  for (const p of PORTALS) {
    const isDetected = Boolean(detectedMap[p.key]);
    const row = document.createElement('div');
    row.className = 'row' + (isDetected ? ' detected' : '');

    const label = document.createElement('label');
    label.className = 'row-left';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = isDetected;
    cb.dataset.portalKey = p.key;
    label.appendChild(cb);

    const text = document.createElement('span');
    text.textContent = p.name;
    label.appendChild(text);

    const right = document.createElement('div');
    right.className = 'row-right';

    const dot = document.createElement('span');
    dot.className = 'dot ' + (isDetected ? 'on' : 'off');
    right.appendChild(dot);

    const stateTxt = document.createElement('span');
    stateTxt.className = 'state-txt' + (isDetected ? ' on' : '');
    stateTxt.textContent = isDetected ? 'Logged In' : (p.optional ? 'Optional' : 'Sign In');
    right.appendChild(stateTxt);

    if (!isDetected) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'open-btn';
      openBtn.textContent = 'Open';
      openBtn.addEventListener('click', () => {
        chrome.tabs.create({ url: p.loginUrl });
      });
      right.appendChild(openBtn);
    }

    row.appendChild(label);
    row.appendChild(right);
    container.appendChild(row);
  }
}

async function readOriginLocalStorageFromOpenTabs(selectedDomains) {
  const origins = [];
  const seenOrigins = new Set();
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url || !tab.url.startsWith('http')) continue;
      let parsed;
      try { parsed = new URL(tab.url); } catch { continue; }
      if (seenOrigins.has(parsed.origin)) continue;
      const host = parsed.hostname.toLowerCase();
      const matches = selectedDomains.some((d) => host === d || host.endsWith('.' + d));
      if (!matches) continue;
      try {
        const res = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => {
            const out = [];
            for (let i = 0; i < window.localStorage.length; i++) {
              const k = window.localStorage.key(i);
              if (k) out.push({ name: k, value: window.localStorage.getItem(k) || '' });
            }
            return out.slice(0, 140);
          },
        });
        const items = res && res[0] && Array.isArray(res[0].result) ? res[0].result : [];
        if (items.length > 0) {
          seenOrigins.add(parsed.origin);
          origins.push({ origin: parsed.origin, localStorage: items });
        }
      } catch {
        // ignore restricted tabs
      }
    }
  } catch {
    // ignore
  }
  return origins;
}

async function trySameOriginOpenTabRelay(targetOrigin, token, accountEmail, payloadBody) {
  try {
    const tabs = await chrome.tabs.query({});
    const cleanTarget = (targetOrigin || '').replace(/\\/+$/, '').toLowerCase();
    const candidates = tabs
      .filter((t) => t.id && t.url && /^https?:\\/\\//i.test(t.url))
      .map((t) => {
        let origin = '';
        let host = '';
        try {
          const u = new URL(t.url);
          origin = u.origin.toLowerCase();
          host = u.hostname.toLowerCase();
        } catch {
          return null;
        }
        let score = 0;
        if (cleanTarget && origin === cleanTarget) score += 100;
        else if (host.endsWith('.run.app') && (host.startsWith('ais-dev-') || host.startsWith('ais-pre-'))) score += 60;
        else if (host === 'localhost' || host === '127.0.0.1') score += 50;
        else return null;
        if (t.active) score += 20;
        return { tab: t, origin, score };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);

    for (const cand of candidates) {
      try {
        const res = await chrome.scripting.executeScript({
          target: { tabId: cand.tab.id },
          args: [token, accountEmail, payloadBody],
          func: async (syncToken, email, body) => {
            try {
              const pingResp = await fetch('/api/agent/sync-ping', { credentials: 'same-origin' });
              const pingJson = await pingResp.json().catch(() => null);
              if (!pingResp.ok || !pingJson || pingJson.service !== 'ai-career-sync') {
                return { matched: false };
              }
              const headers = {
                'Content-Type': 'application/json',
                'X-Sync-Token': syncToken,
              };
              if (email) headers['X-Account-Email'] = email;
              const resp = await fetch('/api/agent/portals/import-cookies', {
                method: 'POST',
                credentials: 'same-origin',
                headers,
                body: JSON.stringify(body),
              });
              const json = await resp.json().catch(() => null);
              if (resp.ok && json && json.ok) {
                try {
                  window.dispatchEvent(new CustomEvent('ai-chrome-sync-complete', { detail: json.data }));
                } catch {}
                return { matched: true, ok: true, status: resp.status, data: json.data };
              }
              return {
                matched: true,
                ok: false,
                status: resp.status,
                error: (json && json.error) || ('Sync failed (HTTP ' + resp.status + ').'),
              };
            } catch (e) {
              return { matched: false, error: e && e.message ? e.message : 'Tab relay error' };
            }
          },
        });

        const result = res && res[0] ? res[0].result : null;
        if (result && result.matched) {
          return { usedRelay: true, origin: cand.origin, ...result };
        }
      } catch {
        // try next candidate tab
      }
    }
  } catch {
    // fallback to direct fetch
  }
  return { usedRelay: false };
}

async function syncNow() {
  const btn = document.getElementById('syncBtn');
  const token = (document.getElementById('tokenInput').value || '').trim();
  const originInputVal = (document.getElementById('originInput').value || '').trim().replace(/\\/+$/, '');
  const targetOrigin = originInputVal || (appConfig.appOrigin || '').replace(/\\/+$/, '');

  if (!token) {
    showStatus('Sync code missing. Open A&I Settings and click "Get 7-Day Sync Code".', true);
    document.getElementById('codeField').classList.add('open');
    return;
  }

  const decoded = decodeSyncTokenPayload(token);
  if (decoded && decoded.exp > 0 && decoded.exp <= Date.now()) {
    showStatus('This Sync Code has expired. Open A&I Settings, generate a fresh 7-Day Sync Code, and paste it below.', true);
    document.getElementById('codeField').classList.add('open');
    return;
  }
  const effectiveEmail = (decoded && decoded.email) || appConfig.accountEmail || '';

  const checkboxes = Array.from(document.querySelectorAll('input[data-portal-key]'));
  const selectedKeys = checkboxes.filter((c) => c.checked).map((c) => c.dataset.portalKey);
  if (selectedKeys.length === 0) {
    showStatus('Tick at least one signed-in (green) portal to sync.', true);
    return;
  }

  btn.disabled = true;
  showStatus('Reading your Chrome logins and syncing securely...', false);

  try {
    const selectedPortals = PORTALS.filter((p) => selectedKeys.includes(p.key));
    const cookies = [];
    for (const portal of selectedPortals) {
      const domainCookies = await getAllCookiesForPortal(portal);
      for (const c of domainCookies) {
        cookies.push({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path || '/',
          expires: typeof c.expirationDate === 'number' ? Math.floor(c.expirationDate) : -1,
          httpOnly: Boolean(c.httpOnly),
          secure: Boolean(c.secure),
          sameSite: c.sameSite === 'strict' ? 'Strict' : c.sameSite === 'no_restriction' ? 'None' : 'Lax',
        });
      }
    }

    const origins = await readOriginLocalStorageFromOpenTabs(selectedPortals.map((p) => p.domain));

    if (cookies.length === 0 && origins.length === 0) {
      showStatus('No signed-in portals found in Chrome yet. Click Open next to LinkedIn, Naukri, or Apna, sign in once, and click Sync again.', true);
      btn.disabled = false;
      return;
    }

    const payloadBody = {
      cookies,
      origins,
      selectedPortals: selectedKeys,
      accountEmail: effectiveEmail,
      userAgent: navigator.userAgent,
    };

    // Primary path: Same-origin relay via any open A&I tab (bypasses Cloud Run CORS/proxy redirects & refreshes UI live)
    let syncData = null;
    const relayRes = await trySameOriginOpenTabRelay(targetOrigin, token, effectiveEmail, payloadBody);
    if (relayRes.usedRelay) {
      if (!relayRes.ok) {
        throw new Error(relayRes.error || 'Sync failed. Copy a fresh 7-Day Sync Code in Settings.');
      }
      syncData = relayRes.data;
    } else {
      if (!targetOrigin) {
        throw new Error('A&I App URL is missing. Keep your A&I Career Consultancy tab open in Chrome and click Sync again.');
      }
      // Fallback path: Direct authenticated fetch with credentials included
      let resp;
      try {
        resp = await fetch(targetOrigin + '/api/agent/portals/import-cookies', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Sync-Token': token,
            ...(effectiveEmail ? { 'X-Account-Email': effectiveEmail } : {}),
          },
          body: JSON.stringify(payloadBody),
        });
      } catch {
        throw new Error(
          'Could not reach A&I directly from this background popup. Open your A&I Career Consultancy app in a Chrome tab first, then click Sync again.'
        );
      }

      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        throw new Error(
          'Your browser session for A&I needs to be active. Open your A&I Career Consultancy tab in Chrome, make sure it loads, then click Sync again.'
        );
      }

      const json = await resp.json().catch(() => null);
      if (!resp.ok || !json || !json.ok) {
        throw new Error((json && json.error) || 'Sync failed (HTTP ' + resp.status + '). Copy a fresh Sync Code in Settings.');
      }
      syncData = json.data;
    }

    const connectedNames = ((syncData && syncData.portals) || [])
      .filter((p) => p.connected)
      .map((p) => p.name);
    const importedCount = (syncData && syncData.importedCount) || cookies.length;

    await chrome.storage.local.set({
      savedSyncToken: token,
      savedAppOrigin: targetOrigin,
    });

    showStatus(
      connectedNames.length > 0
        ? 'Synced ' + importedCount + ' cookies! Connected in A&I: ' + connectedNames.join(', ') + '.'
        : 'Synced ' + importedCount + ' cookies, but no logged-in portal was detected yet. Sign into a portal in Chrome first.',
      connectedNames.length === 0
    );
  } catch (err) {
    showStatus(err && err.message ? err.message : 'Could not complete sync.', true);
  } finally {
    btn.disabled = false;
  }
}

async function init() {
  try {
    const res = await fetch(chrome.runtime.getURL('config.json'));
    appConfig = await res.json();
  } catch {
    showStatus('Missing config.json in extension folder.', true);
  }

  const stored = await chrome.storage.local.get(['savedSyncToken', 'savedAppOrigin']).catch(() => ({}));
  const cfgDecoded = decodeSyncTokenPayload(appConfig.syncToken);
  const storedDecoded = decodeSyncTokenPayload(stored.savedSyncToken);

  // Prefer whichever valid token has the newer expiry so pasted fresh Sync Codes are never overwritten by stale config.json
  let chosenToken = appConfig.syncToken || stored.savedSyncToken || '';
  if (stored.savedSyncToken && storedDecoded && storedDecoded.exp > Date.now()) {
    if (!cfgDecoded || storedDecoded.exp >= cfgDecoded.exp) {
      chosenToken = stored.savedSyncToken;
    }
  }

  const tokenInput = document.getElementById('tokenInput');
  const originInput = document.getElementById('originInput');
  tokenInput.value = chosenToken;
  originInput.value = appConfig.appOrigin || stored.savedAppOrigin || '';

  updateAccountBar(chosenToken);
  tokenInput.addEventListener('input', () => updateAccountBar(tokenInput.value));

  await detectLoggedInPortals();
  renderPortals();

  document.getElementById('syncBtn').addEventListener('click', syncNow);
  document.getElementById('toggleCodeBtn').addEventListener('click', () => {
    document.getElementById('codeField').classList.toggle('open');
  });
}

init();
`;

  const readmeTxt = `A&I CAREER CONSULTANCY — CHROME SYNC v2.1 (20-SECOND ONE-TIME SETUP)
====================================================================

1. Unzip this folder anywhere on your computer.
2. Open Chrome and type:  chrome://extensions
   - Turn ON "Developer mode" (top right).
   - Click "Load unpacked" (top left) and pick the unzipped "ai-chrome-sync" folder.
3. Keep your A&I Career Consultancy tab open in Chrome, then click the "A&I Chrome Sync" icon.
   - Any portal you are already logged into (LinkedIn, Naukri, Apna, Internshala, Google) lights up green.
   - Click "Sync Selected Portals Now" — your Settings & Find Jobs pages update automatically!

Your logins are strictly locked to your active A&I account (${accountEmail || 'your signed-in email'}).
`;

  const zip = new JSZip();
  const folder = zip.folder('ai-chrome-sync');
  const now = new Date();
  const target = folder ?? zip;
  target.file('manifest.json', JSON.stringify(manifest, null, 2), { date: now });
  target.file('config.json', JSON.stringify(config, null, 2), { date: now });
  target.file('popup.html', popupHtml, { date: now });
  target.file('popup.js', popupJs, { date: now });
  target.file('README.txt', readmeTxt, { date: now });

  return zip.generateAsync({
    type: 'nodebuffer',
    platform: 'DOS',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}
