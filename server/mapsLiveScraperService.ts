import fs from 'fs';
import { chromium } from 'playwright-core';
import {
  classifyAndRankCompanyEmails,
  extractContactsFromHtmlOrText,
} from './geminiClient.ts';
import { resolveChromiumExecutablePath } from './browserAgentService.ts';
import { resolveCompanyDomainAndCrawl } from './jobScraperService.ts';
import { normalizeAccountEmail, resolveUserSubPath } from './userIsolation.ts';

export type KolkataZoneId = 'all' | 'sector_v' | 'park_street' | 'dalhousie' | 'kasba';

export interface KolkataZoneSpec {
  id: Exclude<KolkataZoneId, 'all'>;
  label: string;
  hubQuery: string;
  description: string;
  subBlocks: string[];
}

export const KOLKATA_ZONES: KolkataZoneSpec[] = [
  {
    id: 'sector_v',
    label: 'Salt Lake Sector V & New Town',
    hubQuery: 'Salt Lake Sector V New Town Kolkata',
    description: 'IT, BPO, SaaS & Support Hubs',
    subBlocks: [
      'Block EP & GP Salt Lake Sector V Kolkata',
      'Block EN & BN Salt Lake Sector V Kolkata',
      'College More Ring Road Salt Lake Sector V Kolkata',
      'Webel More Salt Lake Sector V Kolkata',
      'New Town Action Area 1 Kolkata',
    ],
  },
  {
    id: 'park_street',
    label: 'Park Street & Camac Street',
    hubQuery: 'Park Street Camac Street Shakespeare Sarani Kolkata',
    description: 'Corporate & Consultancy Offices',
    subBlocks: [
      'Park Street Kolkata',
      'Camac Street Kolkata',
      'Shakespeare Sarani Kolkata',
      'Russell Street Middleton Row Kolkata',
    ],
  },
  {
    id: 'dalhousie',
    label: 'Dalhousie / BBD Bagh & Esplanade',
    hubQuery: 'Dalhousie BBD Bagh Esplanade Kolkata',
    description: 'Finance, Admin & Operations',
    subBlocks: [
      'BBD Bagh Dalhousie Square Kolkata',
      'Strand Road Fairlie Place Kolkata',
      'Esplanade Chowringhee Kolkata',
    ],
  },
  {
    id: 'kasba',
    label: 'Kasba, Ballygunge & EM Bypass',
    hubQuery: 'Kasba Ballygunge EM Bypass Kolkata',
    description: 'Commercial & Service Hubs',
    subBlocks: [
      'Kasba Industrial Estate Kolkata',
      'Acropolis Mall Ruby EM Bypass Kolkata',
      'Ballygunge Circular Road Kolkata',
    ],
  },
];

export interface LiveMapsOfficeRow {
  id: string;
  zoneId: string;
  zoneLabel: string;
  company: string;
  address: string;
  website: string;
  phone: string;
  hrEmail: string;
  rating?: number;
  reviewCount?: number;
  genuinityScore?: number;
  verificationBadge?: string;
  mapsUrl: string;
  extractedAt: string;
  callStatus?: string;
  isDone?: boolean;
}

function getMapsStorePath(accountEmail?: string | null): string {
  return resolveUserSubPath(accountEmail, 'maps-offices.json');
}

export function loadSavedMapsOffices(accountEmail?: string | null): LiveMapsOfficeRow[] {
  try {
    const file = getMapsStorePath(accountEmail);
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
    if (accountEmail) {
      const guestFile = getMapsStorePath(null);
      if (fs.existsSync(guestFile)) {
        const guestParsed = JSON.parse(fs.readFileSync(guestFile, 'utf8'));
        if (Array.isArray(guestParsed) && guestParsed.length > 0) {
          saveMapsOffices(accountEmail, guestParsed);
          return guestParsed;
        }
      }
    }
    return [];
  } catch {
    return [];
  }
}

function saveMapsOffices(accountEmail: string | null | undefined, rows: LiveMapsOfficeRow[]): void {
  try {
    const file = getMapsStorePath(accountEmail);
    fs.writeFileSync(file, JSON.stringify(rows.slice(0, 200), null, 2), 'utf8');
  } catch {
    // ignore storage errors
  }
}

function getMapsBackupPath(accountEmail?: string | null): string {
  return resolveUserSubPath(accountEmail, 'maps-offices.backup.json');
}

export function clearSavedMapsOffices(accountEmail?: string | null): { cleared: boolean; canUndo: boolean } {
  const current = loadSavedMapsOffices(accountEmail);
  if (current.length > 0) {
    try {
      fs.writeFileSync(getMapsBackupPath(accountEmail), JSON.stringify(current, null, 2), 'utf8');
    } catch {
      // ignore backup error
    }
  }
  saveMapsOffices(accountEmail, []);
  return { cleared: true, canUndo: current.length > 0 };
}

export function undoClearMapsOffices(accountEmail?: string | null): LiveMapsOfficeRow[] {
  try {
    const backupFile = getMapsBackupPath(accountEmail);
    if (!fs.existsSync(backupFile)) return loadSavedMapsOffices(accountEmail);
    const parsed = JSON.parse(fs.readFileSync(backupFile, 'utf8'));
    if (Array.isArray(parsed) && parsed.length > 0) {
      saveMapsOffices(accountEmail, parsed);
      return parsed;
    }
  } catch {
    // ignore restore error
  }
  return loadSavedMapsOffices(accountEmail);
}

export function deleteSavedMapsOffice(accountEmail: string | null | undefined, rowId: string): LiveMapsOfficeRow[] {
  const next = loadSavedMapsOffices(accountEmail).filter((r) => r.id !== rowId);
  saveMapsOffices(accountEmail, next);
  return next;
}

export function updateSavedMapsOfficeOutreach(
  accountEmail: string | null | undefined,
  rowId: string,
  patch: { callStatus?: string; isDone?: boolean }
): LiveMapsOfficeRow[] {
  const rows = loadSavedMapsOffices(accountEmail);
  const next = rows.map((r) => {
    if (r.id !== rowId) return r;
    return {
      ...r,
      ...(typeof patch.callStatus === 'string' ? { callStatus: patch.callStatus } : {}),
      ...(typeof patch.isDone === 'boolean' ? { isDone: patch.isDone } : {}),
    };
  });
  saveMapsOffices(accountEmail, next);
  return next;
}

export function formatMapsOfficesCsv(accountEmail?: string | null): {
  filename: string;
  content: string;
} {
  const rows = loadSavedMapsOffices(accountEmail);
  const esc = (v: string) => `"${String(v || '').replace(/"/g, '""')}"`;
  const header = [
    '#',
    'Zone',
    'Company',
    'Rating',
    'Reviews',
    'Genuinity',
    'Address',
    'Website',
    'Phone',
    'HR Email',
    'Google Maps Link',
    'Extracted At',
  ];
  const lines = [
    header.map(esc).join(','),
    ...rows.map((r, i) =>
      [
        String(i + 1),
        r.zoneLabel,
        r.company,
        r.rating ? `${r.rating}` : '',
        r.reviewCount ? `${r.reviewCount}` : '',
        r.verificationBadge || (r.genuinityScore ? `${r.genuinityScore}/100` : ''),
        r.address,
        r.website,
        r.phone,
        r.hrEmail,
        r.mapsUrl,
        r.extractedAt,
      ]
        .map(esc)
        .join(',')
    ),
  ];
  return {
    filename: `kolkata-offices-${new Date().toISOString().slice(0, 10)}.csv`,
    content: lines.join('\r\n'),
  };
}

async function captureMapsScreenshot(page: import('playwright-core').Page): Promise<string> {
  try {
    const buf = await page.screenshot({ type: 'jpeg', quality: 55 });
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  } catch {
    return '';
  }
}

export async function runLiveKolkataMapsScrape(params: {
  roleQuery: string;
  zoneId: KolkataZoneId;
  accountEmail?: string;
  maxPerZone?: number;
  signal?: AbortSignal;
  isPaused?: () => boolean;
  onLog?: (entry: { time: string; text: string; tone: 'info' | 'ok' | 'warn' }) => void;
  onProgress: (info: {
    phase: string;
    zoneLabel: string;
    currentOffice: string;
    completedCount: number;
    totalCount: number;
    etaSeconds: number;
    screenshotDataUrl?: string;
  }) => void;
  onRow: (row: LiveMapsOfficeRow) => void;
}): Promise<LiveMapsOfficeRow[]> {
  const cleanEmail = normalizeAccountEmail(params.accountEmail) || undefined;
  const zones =
    params.zoneId === 'all'
      ? KOLKATA_ZONES
      : KOLKATA_ZONES.filter((z) => z.id === params.zoneId);
  const MAX_TOTAL_ROWS = 25;
  const MIN_TARGET_ROWS = 5;
  const logStep = (text: string, tone: 'info' | 'ok' | 'warn' = 'info') => {
    params.onLog?.({
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      text,
      tone,
    });
  };
  const waitIfPaused = async () => {
    while (params.isPaused?.() && !params.signal?.aborted) {
      await new Promise((r) => setTimeout(r, 400));
    }
  };
  const cleanRole = (params.roleQuery || 'Customer Support Executive')
    .replace(/[^a-zA-Z0-9\s/-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  const keywordVariants = Array.from(
    new Set(
      [
        cleanRole,
        `${cleanRole.split(/\s+/).slice(0, 2).join(' ')} Office`,
        'IT BPO Corporate Office',
        'Customer Support Center',
      ]
        .map((k) => k.trim())
        .filter((k) => k.length >= 3)
    )
  );

  const existing = loadSavedMapsOffices(cleanEmail);
  const rowMap = new Map<string, LiveMapsOfficeRow>();
  const seenCompanies = new Set<string>();
  const seenDomains = new Set<string>();
  for (const r of existing) {
    rowMap.set(r.id, r);
  }

  const collected: LiveMapsOfficeRow[] = [];
  const totalEstimated = MAX_TOTAL_ROWS;
  let completed = 0;
  const startedAt = Date.now();

  const computeEta = (done: number, total: number) => {
    if (done <= 0) return total * 5;
    const elapsedSec = (Date.now() - startedAt) / 1000;
    const perItem = elapsedSec / done;
    return Math.max(0, Math.round(perItem * Math.max(0, total - done)));
  };

  let execPath: string | undefined;
  let extraArgs: string[] = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled'];
  if (process.env.VERCEL === '1') {
    const sparticuz = await import('@sparticuz/chromium');
    execPath = await sparticuz.default.executablePath();
    if (Array.isArray(sparticuz.default.args)) {
      extraArgs = [...sparticuz.default.args, '--disable-blink-features=AutomationControlled'];
    }
  } else {
    execPath = resolveChromiumExecutablePath();
  }

  if (!execPath) {
    params.onProgress({
      phase: 'Browser unavailable',
      zoneLabel: zones[0]?.label || 'Kolkata',
      currentOffice: 'Chromium executable not found on this machine.',
      completedCount: 0,
      totalCount: 0,
      etaSeconds: 0,
    });
    return [];
  }

  const browser = await chromium.launch({
    executablePath: execPath,
    headless: true,
    args: extraArgs,
  });

  const page = await browser.newPage({
    viewport: { width: 1200, height: 760 },
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
  });

  try {
    for (const kw of keywordVariants) {
      if (params.signal?.aborted || collected.length >= MAX_TOTAL_ROWS) break;
      if (kw !== keywordVariants[0] && collected.length >= MIN_TARGET_ROWS && zones.length > 1) break;

      for (const zone of zones) {
        if (params.signal?.aborted || collected.length >= MAX_TOTAL_ROWS) break;

        for (const subBlock of zone.subBlocks) {
          if (params.signal?.aborted || collected.length >= MAX_TOTAL_ROWS) break;
          await waitIfPaused();

          const query = `${kw} in ${subBlock}`;
          logStep(`Scanning ${zone.label} → ${subBlock} (${kw})`, 'info');
          params.onProgress({
            phase: `Block Scan: ${subBlock}`,
            zoneLabel: zone.label,
            currentOffice: `Zooming into ${subBlock}...`,
            completedCount: completed,
            totalCount: totalEstimated,
            etaSeconds: computeEta(completed, totalEstimated),
          });

        try {
          await page.goto(
            `https://www.google.com/maps/search/${encodeURIComponent(query)}`,
            { waitUntil: 'domcontentloaded', timeout: 15000 }
          );
          await page.waitForTimeout(2400);

          // Zoom in to focus tightly on this Kolkata office hub, then scroll feed to load up to 15-20 cards
          await page.locator('button[aria-label="Zoom in"]').first().click({ timeout: 1500 }).catch(() => undefined);
          await page.waitForTimeout(900);
          const feed = page.locator('div[role="feed"]').first();
          for (let s = 0; s < 3; s++) {
            await feed.evaluate((el) => el.scrollBy(0, 1100)).catch(() => undefined);
            await page.waitForTimeout(700);
          }

          const cards = page.locator('a.hfpxzc');
          const count = Math.min(20, await cards.count().catch(() => 0));
          const zoneShot = await captureMapsScreenshot(page);

          params.onProgress({
            phase: `Found ${count} places in ${zone.label}`,
            zoneLabel: zone.label,
            currentOffice: count > 0 ? `Verifying offices in ${zone.label}...` : `No cards found in ${zone.label}`,
            completedCount: completed,
            totalCount: totalEstimated,
            etaSeconds: computeEta(completed, totalEstimated),
            screenshotDataUrl: zoneShot,
          });

          for (let i = 0; i < count; i++) {
            if (params.signal?.aborted || collected.length >= MAX_TOTAL_ROWS) break;
            await waitIfPaused();
            const card = cards.nth(i);
            const ariaName = ((await card.getAttribute('aria-label').catch(() => '')) || '').trim();
            const href = ((await card.getAttribute('href').catch(() => '')) || '').trim();
            if (!ariaName) continue;

            const normComp = ariaName.toLowerCase().replace(/[^a-z0-9]/g, '');
            if (!normComp || seenCompanies.has(normComp)) continue;
            seenCompanies.add(normComp);

          await card.click({ timeout: 3500 }).catch(() => undefined);
          await page.waitForTimeout(1500);
          const cardShot = await captureMapsScreenshot(page);

          params.onProgress({
            phase: `Extracting ${zone.label}`,
            zoneLabel: zone.label,
            currentOffice: ariaName,
            completedCount: completed,
            totalCount: totalEstimated,
            etaSeconds: computeEta(completed, totalEstimated),
            screenshotDataUrl: cardShot,
          });

          const details = await page
            .evaluate(() => {
              const addressEl = document.querySelector('button[data-item-id="address"] .Io6YTe');
              const phoneEl = document.querySelector('button[data-item-id^="phone:tel:"] .Io6YTe');
              const webEl = document.querySelector('a[data-item-id="authority"]') as HTMLAnchorElement | null;
              const ratingEl = document.querySelector('div.F7nice span[aria-hidden="true"]');
              const reviewsEl = document.querySelector('div.F7nice span[aria-label*="review" i]');
              const bodyText = (document.body.innerText || '').slice(0, 3000);
              const ratingNum = parseFloat((ratingEl?.textContent || '').replace(/[^\d.]/g, '')) || 0;
              const revRaw = (reviewsEl?.getAttribute('aria-label') || reviewsEl?.textContent || '').replace(/[^\d]/g, '');
              const reviewNum = parseInt(revRaw, 10) || 0;
              const isClosed = /\bpermanently closed\b/i.test(bodyText);
              const isClaimed = !/\bclaim this business\b/i.test(bodyText);
              return {
                address: (addressEl?.textContent || '').trim(),
                phone: (phoneEl?.textContent || '').trim(),
                website: (webEl?.href || '').trim(),
                rating: ratingNum,
                reviewCount: reviewNum,
                isClosed,
                isClaimed,
              };
            })
            .catch(() => ({
              address: '',
              phone: '',
              website: '',
              rating: 0,
              reviewCount: 0,
              isClosed: false,
              isClaimed: true,
            }));

          // Multi-faceted genuinity gate:
          // 1. Skip permanently closed businesses or obvious coworking/retail-store noise
          if (details.isClosed) continue;
          if (/\b(airtel store|jio store|vi store|coworking|regus)\b/i.test(ariaName) && !details.website) continue;

          // 2. Verify official website reachability (website is mandatory for genuinity unless high-review verified brand)
          let websiteReachable = false;
          let hrEmail = '';
          let phone = details.phone;

          if (details.website) {
            try {
              const ctrl = new AbortController();
              const timer = setTimeout(() => ctrl.abort(), 3500);
              const res = await fetch(details.website, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
              if (res.ok) {
                websiteReachable = true;
                const html = (await res.text()).slice(0, 180000);
                const extracted = extractContactsFromHtmlOrText({ html, text: html });
                const ranked = classifyAndRankCompanyEmails({
                  emails: extracted.emails,
                  companyName: ariaName,
                  companyWebsiteUrl: details.website,
                  scrapedFromOfficialWebsite: true,
                });
                hrEmail = ranked.bestEmail || '';
                if (!phone && extracted.phones[0]) phone = extracted.phones[0];
              }
            } catch {
              // ignore website crawl timeout
            }
          } else {
            try {
              const resolved = await resolveCompanyDomainAndCrawl(ariaName, 2600);
              if (resolved.websiteUrl) {
                details.website = resolved.websiteUrl;
                websiteReachable = true;
              }
              if (resolved.emails[0]) hrEmail = resolved.emails[0];
              if (!phone && resolved.phones[0]) phone = resolved.phones[0];
            } catch {
              // ignore
            }
          }

          // Strict genuinity check: require an official website (either from Google Maps or verified domain crawl)
          // and reject low-rated unverified listings (< 3.0 stars with < 5 reviews)
          if (!details.website) {
            logStep(`Skipped ${ariaName} (no official website)`, 'warn');
            continue;
          }
          if (details.rating > 0 && details.rating < 3.0 && details.reviewCount < 5) {
            logStep(`Skipped ${ariaName} (low rating ${details.rating}★)`, 'warn');
            continue;
          }

          // Deduplicate by website domain as well
          let webHost = '';
          try {
            webHost = new URL(details.website).hostname.toLowerCase().replace(/^www\./, '');
          } catch {
            webHost = '';
          }
          if (webHost && seenDomains.has(webHost)) continue;
          if (webHost) seenDomains.add(webHost);

          let genuinityScore = 35;
          if (details.website) genuinityScore += 25;
          if (websiteReachable) genuinityScore += 15;
          if (details.isClaimed) genuinityScore += 10;
          if (details.rating >= 3.8) genuinityScore += 8;
          else if (details.rating >= 3.2) genuinityScore += 4;
          if (details.reviewCount >= 20) genuinityScore += 7;
          else if (details.reviewCount >= 5) genuinityScore += 4;
          genuinityScore = Math.min(100, genuinityScore);

          const verificationBadge = [
            websiteReachable ? 'Site OK' : 'Site Listed',
            details.rating > 0 ? `${details.rating}★` : '',
            details.reviewCount > 0 ? `(${details.reviewCount})` : '',
          ]
            .filter(Boolean)
            .join(' · ');

          const row: LiveMapsOfficeRow = {
            id: `${zone.id}::${ariaName.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40)}`,
            zoneId: zone.id,
            zoneLabel: zone.label,
            company: ariaName,
            address: details.address || zone.hubQuery,
            website: details.website,
            phone,
            hrEmail,
            rating: details.rating || undefined,
            reviewCount: details.reviewCount || undefined,
            genuinityScore,
            verificationBadge,
            mapsUrl: href || `https://www.google.com/maps/search/${encodeURIComponent(`${ariaName} ${zone.hubQuery}`)}`,
            extractedAt: new Date().toISOString(),
          };

          rowMap.set(row.id, row);
          collected.push(row);
          saveMapsOffices(cleanEmail, Array.from(rowMap.values()));
          logStep(
            `Verified ${ariaName} (${verificationBadge}) — ${phone || 'No phone'} · ${hrEmail || 'No HR email'}`,
            'ok'
          );
          params.onRow(row);
          completed += 1;
        }
      } catch {
        // continue to next sub-block
      }
        }
      }
    }
  } finally {
    await page.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }

  params.onProgress({
    phase: 'Completed',
    zoneLabel: zones.length > 1 ? 'All Kolkata Zones' : zones[0]?.label || 'Kolkata',
    currentOffice: `Extracted ${collected.length} verified office(s)`,
    completedCount: completed,
    totalCount: completed,
    etaSeconds: 0,
  });

  return collected;
}

export interface MapsScrapeLogEntry {
  time: string;
  text: string;
  tone: 'info' | 'ok' | 'warn';
}

export interface BackgroundMapsJobState {
  running: boolean;
  paused: boolean;
  phase: string;
  zoneLabel: string;
  currentOffice: string;
  completedCount: number;
  totalCount: number;
  etaSeconds: number;
  screenshotDataUrl: string;
  rows: LiveMapsOfficeRow[];
  logs: MapsScrapeLogEntry[];
  error: string;
  updatedAt: number;
}

const backgroundMapsJobs = new Map<
  string,
  { state: BackgroundMapsJobState; abortController: AbortController | null }
>();

function getJobKey(accountEmail?: string | null): string {
  return normalizeAccountEmail(accountEmail) || 'guest-default';
}

export function getBackgroundMapsScrapeStatus(accountEmail?: string | null): BackgroundMapsJobState {
  const key = getJobKey(accountEmail);
  const existing = backgroundMapsJobs.get(key);
  if (existing) {
    return existing.state;
  }
  return {
    running: false,
    paused: false,
    phase: 'Idle',
    zoneLabel: '',
    currentOffice: '',
    completedCount: 0,
    totalCount: 0,
    etaSeconds: 0,
    screenshotDataUrl: '',
    rows: loadSavedMapsOffices(accountEmail),
    logs: [],
    error: '',
    updatedAt: Date.now(),
  };
}

export function pauseBackgroundMapsScrape(accountEmail?: string | null): BackgroundMapsJobState {
  const key = getJobKey(accountEmail);
  const entry = backgroundMapsJobs.get(key);
  if (entry && entry.state.running) {
    entry.state.paused = true;
    entry.state.phase = 'Paused by user';
    entry.state.updatedAt = Date.now();
    return entry.state;
  }
  return getBackgroundMapsScrapeStatus(accountEmail);
}

export function resumeBackgroundMapsScrape(accountEmail?: string | null): BackgroundMapsJobState {
  const key = getJobKey(accountEmail);
  const entry = backgroundMapsJobs.get(key);
  if (entry && entry.state.running) {
    entry.state.paused = false;
    entry.state.phase = 'Resuming scan...';
    entry.state.updatedAt = Date.now();
    return entry.state;
  }
  return getBackgroundMapsScrapeStatus(accountEmail);
}

export function stopBackgroundMapsScrape(accountEmail?: string | null): BackgroundMapsJobState {
  const key = getJobKey(accountEmail);
  const entry = backgroundMapsJobs.get(key);
  if (entry) {
    entry.abortController?.abort();
    entry.state.running = false;
    entry.state.paused = false;
    entry.state.phase = 'Stopped';
    entry.state.updatedAt = Date.now();
    return entry.state;
  }
  return getBackgroundMapsScrapeStatus(accountEmail);
}

export function startBackgroundMapsScrape(params: {
  roleQuery: string;
  zoneId: KolkataZoneId;
  accountEmail?: string;
  maxPerZone?: number;
}): BackgroundMapsJobState {
  const key = getJobKey(params.accountEmail);
  const prev = backgroundMapsJobs.get(key);
  if (prev?.state.running) {
    return prev.state;
  }

  const ctrl = new AbortController();
  const initialRows = loadSavedMapsOffices(params.accountEmail);
  const state: BackgroundMapsJobState = {
    running: true,
    paused: false,
    phase: 'Starting Block-by-Block Kolkata Scraper...',
    zoneLabel: params.zoneId === 'all' ? 'All Kolkata Zones' : params.zoneId,
    currentOffice: 'Launching Chromium for Google Maps...',
    completedCount: 0,
    totalCount: 25,
    etaSeconds: 60,
    screenshotDataUrl: '',
    rows: initialRows,
    logs: [],
    error: '',
    updatedAt: Date.now(),
  };

  backgroundMapsJobs.set(key, { state, abortController: ctrl });

  void runLiveKolkataMapsScrape({
    roleQuery: params.roleQuery,
    zoneId: params.zoneId,
    accountEmail: params.accountEmail,
    maxPerZone: params.maxPerZone,
    signal: ctrl.signal,
    isPaused: () => state.paused,
    onLog: (entry) => {
      state.logs = [entry, ...state.logs].slice(0, 40);
      state.updatedAt = Date.now();
    },
    onProgress: (info) => {
      if (!state.paused) {
        state.phase = info.phase;
      }
      state.zoneLabel = info.zoneLabel;
      state.currentOffice = info.currentOffice;
      state.completedCount = info.completedCount;
      state.totalCount = info.totalCount;
      state.etaSeconds = info.etaSeconds;
      if (info.screenshotDataUrl) {
        state.screenshotDataUrl = info.screenshotDataUrl;
      }
      state.updatedAt = Date.now();
    },
    onRow: (row) => {
      state.rows = [row, ...state.rows.filter((r) => r.id !== row.id)];
      state.updatedAt = Date.now();
    },
  })
    .then(() => {
      state.running = false;
      state.paused = false;
      state.updatedAt = Date.now();
    })
    .catch((err) => {
      state.running = false;
      state.paused = false;
      state.error = err instanceof Error ? err.message : 'Google Maps scrape failed.';
      state.phase = 'Error';
      state.updatedAt = Date.now();
    });

  return state;
}

function sanitizeEntryRole(raw?: string): string {
  const cleaned = String(raw || '')
    .split('|')
    .map((part) => part.trim())
    .filter((part) => part && !/\b(lead|manager|director|head|vp|chief)\b/i.test(part));
  return cleaned[0] || 'Customer Support Executive';
}

function cleanDisplayCompany(raw?: string): string {
  return String(raw || 'your organization')
    .replace(/[\u{1F1E6}-\u{1F1FF}\uFFFD]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function generateCallPrepScript(params: {
  candidateName: string;
  candidateHeadline: string;
  skills: string[];
  company: string;
  roleTitle: string;
  zoneOrAddress: string;
}): {
  callIntro: string;
  directAsk: string;
  emailIntro: string;
} {
  const name = (params.candidateName || 'Candidate').trim();
  const role = sanitizeEntryRole(params.roleTitle || params.candidateHeadline);
  const topSkills = params.skills.filter(Boolean).slice(0, 3).join(', ') || 'Customer Support, CRM, and Communication';
  const company = cleanDisplayCompany(params.company);
  const loc = (params.zoneOrAddress || 'Kolkata').trim();

  const callIntro =
    `Good morning/afternoon. My name is ${name}, and I am calling from Kolkata regarding entry-level ${role} opportunities at ${company}. ` +
    `I have hands-on skills in ${topSkills}, and I am genuinely interested in joining your team and contributing right away.`;

  const directAsk =
    `I wanted to check if there are any current job openings or walk-in interviews available at your ${loc} office, as I would love to be considered and can send over my updated CV right away. ` +
    `Please let me know the best HR email address or WhatsApp number so I can share my profile today.`;

  const emailIntro =
    `Dear ${company} Hiring Team,\n\n` +
    `My name is ${name}, and I am writing to express my sincere interest in entry-level ${role} opportunities at your ${loc} office. ` +
    `With hands-on skills in ${topSkills}, I am eager to contribute to your customer experience and operations team.\n\n` +
    `I have attached my updated CV for your kind consideration and would be grateful for an opportunity to speak with your team.`;

  return { callIntro, directAsk, emailIntro };
}
