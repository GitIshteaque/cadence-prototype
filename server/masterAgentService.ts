import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { callPrimaryLlmText, getActiveProviderInfo } from './geminiClient.ts';
import { resolveUserSubPath } from './userIsolation.ts';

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

export interface MasterDomainStats {
  domain: string;
  portalName: string;
  successCount: number;
  emailSuccessCount: number;
  failCount: number;
  wafBlockCount: number;
  signupWallCount: number;
  userSkipCount: number;
  userRemoveCount: number;
  lastOutcome: MasterEventType;
  lastReason: string;
  updatedAt: string;
}

export interface MasterLearnedRule {
  id: string;
  source: 'auto_learned' | 'user_taught' | 'default';
  action: MasterRuleAction;
  target: string; // normalized domain or portal name or 'unconnected_external'
  summary: string;
  confidence: number; // 0-100
  hitCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface LearnedBrowserAction {
  id: string;
  domain: string;
  urlPattern: string;
  pageTitleHint: string;
  tag: string;
  role: string;
  text: string;
  label: string;
  placeholder: string;
  name: string;
  actionType: 'click' | 'type';
  sampleValue?: string;
  hitCount: number;
  createdAt: string;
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

export interface MasterAgentMemory {
  version: number;
  updatedAt: string;
  settings: MasterAgentSettings;
  domainStats: Record<string, MasterDomainStats>;
  learnedRules: MasterLearnedRule[];
  learnedBrowserActions: LearnedBrowserAction[];
  recentEvents: MasterAgentEventRecord[];
  lastRunReport: MasterRunReport | null;
  runHistory: MasterRunReport[];
  stats: {
    totalDecisions: number;
    autoBypassedCount: number;
    autoRemovedCount: number;
    portalAppliedCount: number;
    emailSentCount: number;
    qualificationSkippedCount: number;
    suspicionSkippedCount: number;
  };
}

export interface MasterDecisionResult {
  decision: 'portal_and_email' | 'email_only_bypass' | 'auto_remove';
  reason: string;
  matchedRuleId?: string;
  domain: string;
  portalName: string;
  confidence: number;
}

const KNOWN_PORTAL_DOMAINS: Array<{ match: string; portalName: string; portalKey: string }> = [
  { match: 'linkedin.com', portalName: 'LinkedIn', portalKey: 'linkedin' },
  { match: 'naukri.com', portalName: 'Naukri', portalKey: 'naukri' },
  { match: 'apna.co', portalName: 'Apna', portalKey: 'apna' },
  { match: 'foundit.in', portalName: 'Foundit', portalKey: 'foundit' },
  { match: 'monsterindia.com', portalName: 'Foundit', portalKey: 'foundit' },
  { match: 'internshala.com', portalName: 'Internshala', portalKey: 'internshala' },
  { match: 'shine.com', portalName: 'Shine', portalKey: 'shine' },
  { match: 'indeed.com', portalName: 'Indeed', portalKey: 'indeed' },
  { match: 'remotive.com', portalName: 'Remote Boards', portalKey: 'remote' },
  { match: 'remoteok.com', portalName: 'Remote Boards', portalKey: 'remote' },
  { match: 'jobicy.com', portalName: 'Remote Boards', portalKey: 'remote' },
  { match: 'himalayas.app', portalName: 'Remote Boards', portalKey: 'remote' },
  { match: 'arbeitnow.com', portalName: 'Remote Boards', portalKey: 'remote' },
  { match: 'themuse.com', portalName: 'Remote Boards', portalKey: 'remote' },
  { match: 'weworkremotely.com', portalName: 'Remote Boards', portalKey: 'remote' },
  { match: 'greenhouse.io', portalName: 'Company ATS', portalKey: 'ats' },
  { match: 'lever.co', portalName: 'Company ATS', portalKey: 'ats' },
  { match: 'ashbyhq.com', portalName: 'Company ATS', portalKey: 'ats' },
  { match: 'workable.com', portalName: 'Company ATS', portalKey: 'ats' },
];

export function extractNormalizedDomain(rawUrl?: string, fallbackPortal?: string): {
  domain: string;
  portalName: string;
  portalKey: string;
} {
  let host = '';
  if (rawUrl && rawUrl.trim()) {
    try {
      const parsed = new URL(rawUrl.trim().startsWith('http') ? rawUrl.trim() : `https://${rawUrl.trim()}`);
      host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      host = '';
    }
  }

  if (host) {
    const parts = host.split('.').filter(Boolean);
    let root = host;
    if (parts.length >= 3) {
      const lastTwo = parts.slice(-2).join('.');
      if (['co.in', 'org.in', 'net.in', 'co.uk', 'com.au'].includes(lastTwo)) {
        root = parts.slice(-3).join('.');
      } else {
        root = lastTwo;
      }
    }
    const known = KNOWN_PORTAL_DOMAINS.find((p) => root === p.match || host.endsWith(`.${p.match}`));
    if (known) {
      return { domain: known.match, portalName: known.portalName, portalKey: known.portalKey };
    }
    return {
      domain: root,
      portalName: fallbackPortal?.trim() || root,
      portalKey: 'external',
    };
  }

  const fb = (fallbackPortal || '').trim();
  const fbLower = fb.toLowerCase();
  if (fbLower.includes('linkedin')) return { domain: 'linkedin.com', portalName: 'LinkedIn', portalKey: 'linkedin' };
  if (fbLower.includes('naukri')) return { domain: 'naukri.com', portalName: 'Naukri', portalKey: 'naukri' };
  if (fbLower.includes('apna')) return { domain: 'apna.co', portalName: 'Apna', portalKey: 'apna' };
  if (fbLower.includes('foundit') || fbLower.includes('monster'))
    return { domain: 'foundit.in', portalName: 'Foundit', portalKey: 'foundit' };
  if (fbLower.includes('internshala'))
    return { domain: 'internshala.com', portalName: 'Internshala', portalKey: 'internshala' };
  if (fbLower.includes('shine')) return { domain: 'shine.com', portalName: 'Shine', portalKey: 'shine' };
  if (fbLower.includes('kolkata') || fbLower.includes('maps') || fbLower.includes('local'))
    return { domain: 'local-office', portalName: 'Local Office', portalKey: 'local' };

  return { domain: fbLower || 'external-site', portalName: fb || 'External Site', portalKey: 'external' };
}

function getMemoryPath(accountEmail?: string | null): string {
  return resolveUserSubPath(accountEmail, 'master-memory.json');
}

function createDefaultMemory(): MasterAgentMemory {
  const now = new Date().toISOString();
  return {
    version: 2,
    updatedAt: now,
    settings: {
      autopilotEnabled: true,
      autoBypassSignupWalls: true,
      autoRemoveDeadEnds: true,
      enforceQualificationCheck: true,
      skipSuspiciousJobs: true,
    },
    domainStats: {},
    learnedRules: [
      {
        id: 'default-unconnected-signup',
        source: 'default',
        action: 'bypass_to_email',
        target: 'unconnected_external',
        summary:
          'When a job leads to an unconnected external signup/login wall, skip the portal form, send an HR email with your tailored CV, or auto-remove cleanly if no HR email exists.',
        confidence: 95,
        hitCount: 0,
        createdAt: now,
        updatedAt: now,
      },
    ],
    learnedBrowserActions: [],
    recentEvents: [],
    lastRunReport: null,
    runHistory: [],
    stats: {
      totalDecisions: 0,
      autoBypassedCount: 0,
      autoRemovedCount: 0,
      portalAppliedCount: 0,
      emailSentCount: 0,
      qualificationSkippedCount: 0,
      suspicionSkippedCount: 0,
    },
  };
}

function loadMemory(accountEmail?: string | null): MasterAgentMemory {
  const filePath = getMemoryPath(accountEmail);
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<MasterAgentMemory>;
      const base = createDefaultMemory();
      const connectedMajorSet = new Set(['linkedin.com', 'apna.co', 'naukri.com', 'internshala.com', 'shine.com']);
      const rawRules =
        Array.isArray(parsed.learnedRules) && parsed.learnedRules.length > 0
          ? parsed.learnedRules
          : base.learnedRules;
      // Auto-heal stale auto_learned bypass/removal rules that were wrongly learned on primary portals
      const healedRules = rawRules.filter(
        (r) =>
          !(
            r.source === 'auto_learned' &&
            connectedMajorSet.has((r.target || '').toLowerCase()) &&
            (r.action === 'bypass_to_email' || r.action === 'auto_remove_dead_end')
          )
      );
      return {
        version: 2,
        updatedAt: parsed.updatedAt || base.updatedAt,
        settings: {
          autopilotEnabled: parsed.settings?.autopilotEnabled ?? true,
          autoBypassSignupWalls: parsed.settings?.autoBypassSignupWalls ?? true,
          autoRemoveDeadEnds: parsed.settings?.autoRemoveDeadEnds ?? true,
          enforceQualificationCheck: parsed.settings?.enforceQualificationCheck ?? true,
          skipSuspiciousJobs: parsed.settings?.skipSuspiciousJobs ?? true,
        },
        domainStats: parsed.domainStats && typeof parsed.domainStats === 'object' ? parsed.domainStats : {},
        learnedRules: healedRules.length > 0 ? healedRules : base.learnedRules,
        learnedBrowserActions: Array.isArray(parsed.learnedBrowserActions)
          ? parsed.learnedBrowserActions.slice(0, 80)
          : [],
        recentEvents: Array.isArray(parsed.recentEvents) ? parsed.recentEvents.slice(0, 60) : [],
        lastRunReport: parsed.lastRunReport && typeof parsed.lastRunReport === 'object' ? parsed.lastRunReport : null,
        runHistory: Array.isArray(parsed.runHistory) ? parsed.runHistory.slice(0, 10) : [],
        stats: {
          totalDecisions: Number(parsed.stats?.totalDecisions || 0),
          autoBypassedCount: Number(parsed.stats?.autoBypassedCount || 0),
          autoRemovedCount: Number(parsed.stats?.autoRemovedCount || 0),
          portalAppliedCount: Number(parsed.stats?.portalAppliedCount || 0),
          emailSentCount: Number(parsed.stats?.emailSentCount || 0),
          qualificationSkippedCount: Number(parsed.stats?.qualificationSkippedCount || 0),
          suspicionSkippedCount: Number(parsed.stats?.suspicionSkippedCount || 0),
        },
      };
    }
  } catch {
    // Corrupted file fallback
  }
  return createDefaultMemory();
}

function saveMemory(accountEmail: string | null | undefined, memory: MasterAgentMemory): void {
  const filePath = getMemoryPath(accountEmail);
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  memory.updatedAt = new Date().toISOString();
  memory.recentEvents = memory.recentEvents.slice(0, 60);
  memory.learnedBrowserActions = (memory.learnedBrowserActions || []).slice(0, 80);
  memory.runHistory = (memory.runHistory || []).slice(0, 10);
  fs.writeFileSync(filePath, JSON.stringify(memory, null, 2), 'utf8');
}

function upsertLearnedRule(
  memory: MasterAgentMemory,
  params: {
    target: string;
    action: MasterRuleAction;
    summary: string;
    source: 'auto_learned' | 'user_taught' | 'default';
    confidence: number;
  }
): MasterLearnedRule {
  const now = new Date().toISOString();
  const normalizedTarget = params.target.trim().toLowerCase();
  const existing = memory.learnedRules.find(
    (r) => r.target.toLowerCase() === normalizedTarget && r.source !== 'user_taught'
  );
  if (existing && params.source !== 'user_taught') {
    existing.action = params.action;
    existing.summary = params.summary;
    existing.confidence = Math.max(existing.confidence, params.confidence);
    existing.hitCount += 1;
    existing.updatedAt = now;
    return existing;
  }

  // If user_taught for same target, replace previous rule for same target
  if (params.source === 'user_taught') {
    memory.learnedRules = memory.learnedRules.filter(
      (r) => !(r.target.toLowerCase() === normalizedTarget && r.action === params.action)
    );
  }

  const rule: MasterLearnedRule = {
    id: `rule-${crypto.randomBytes(5).toString('hex')}`,
    source: params.source,
    action: params.action,
    target: normalizedTarget,
    summary: params.summary,
    confidence: params.confidence,
    hitCount: 1,
    createdAt: now,
    updatedAt: now,
  };
  memory.learnedRules.unshift(rule);
  memory.learnedRules = memory.learnedRules.slice(0, 40);
  return rule;
}

export function getMasterAgentMemory(accountEmail?: string | null): MasterAgentMemory & {
  activeLlmProvider: string;
  activeLlmModel: string;
  geminiDisabled: boolean;
} {
  const memory = loadMemory(accountEmail);
  const provider = getActiveProviderInfo();
  return {
    ...memory,
    activeLlmProvider: provider.primaryProvider,
    activeLlmModel: provider.model,
    geminiDisabled: provider.geminiDisabled,
  };
}

export function updateMasterAgentSettings(
  accountEmail: string | null | undefined,
  patch: Partial<MasterAgentSettings>
): MasterAgentMemory {
  const memory = loadMemory(accountEmail);
  if (typeof patch.autopilotEnabled === 'boolean') {
    memory.settings.autopilotEnabled = patch.autopilotEnabled;
  }
  if (typeof patch.autoBypassSignupWalls === 'boolean') {
    memory.settings.autoBypassSignupWalls = patch.autoBypassSignupWalls;
  }
  if (typeof patch.autoRemoveDeadEnds === 'boolean') {
    memory.settings.autoRemoveDeadEnds = patch.autoRemoveDeadEnds;
  }
  if (typeof patch.enforceQualificationCheck === 'boolean') {
    memory.settings.enforceQualificationCheck = patch.enforceQualificationCheck;
  }
  if (typeof patch.skipSuspiciousJobs === 'boolean') {
    memory.settings.skipSuspiciousJobs = patch.skipSuspiciousJobs;
  }
  saveMemory(accountEmail, memory);
  return memory;
}

export function deleteMasterAgentRule(
  accountEmail: string | null | undefined,
  ruleId: string
): MasterAgentMemory {
  const memory = loadMemory(accountEmail);
  memory.learnedRules = memory.learnedRules.filter((r) => r.id !== ruleId);
  saveMemory(accountEmail, memory);
  return memory;
}

export function resetMasterAgentMemory(accountEmail?: string | null): MasterAgentMemory {
  const fresh = createDefaultMemory();
  saveMemory(accountEmail, fresh);
  return fresh;
}

export function recordMasterAgentEvent(
  accountEmail: string | null | undefined,
  input: {
    eventType: MasterEventType;
    company?: string;
    title?: string;
    url?: string;
    portal?: string;
    detail?: string;
  }
): { memory: MasterAgentMemory; learnedRule?: MasterLearnedRule } {
  const memory = loadMemory(accountEmail);
  const { domain, portalName } = extractNormalizedDomain(input.url, input.portal);
  const now = new Date().toISOString();

  const existingStats: MasterDomainStats = memory.domainStats[domain] || {
    domain,
    portalName,
    successCount: 0,
    emailSuccessCount: 0,
    failCount: 0,
    wafBlockCount: 0,
    signupWallCount: 0,
    userSkipCount: 0,
    userRemoveCount: 0,
    lastOutcome: input.eventType,
    lastReason: input.detail || '',
    updatedAt: now,
  };

  existingStats.portalName = portalName || existingStats.portalName;
  existingStats.lastOutcome = input.eventType;
  existingStats.lastReason = (input.detail || '').slice(0, 260);
  existingStats.updatedAt = now;

  let learnedRule: MasterLearnedRule | undefined;
  let learnedAction = '';

  switch (input.eventType) {
    case 'portal_applied':
    case 'user_marked_done':
      existingStats.successCount += 1;
      memory.stats.portalAppliedCount += 1;
      if (existingStats.successCount >= 2 && existingStats.wafBlockCount === 0) {
        learnedRule = upsertLearnedRule(memory, {
          target: domain,
          action: 'prefer_portal',
          summary: `${portalName} (${domain}) submits reliably (${existingStats.successCount} verified applications) — prioritize in Master Autopilot.`,
          source: 'auto_learned',
          confidence: Math.min(98, 75 + existingStats.successCount * 5),
        });
        learnedAction = `Prioritized ${portalName}`;
      }
      break;

    case 'email_sent':
      existingStats.emailSuccessCount += 1;
      memory.stats.emailSentCount += 1;
      break;

    case 'waf_blocked':
      existingStats.wafBlockCount += 1;
      existingStats.failCount += 1;
      learnedRule = upsertLearnedRule(memory, {
        target: domain,
        action: 'bypass_to_email',
        summary: `${portalName} (${domain}) blocks automated browsers with a firewall (Access Denied). Skip browser form and go straight to HR email + CV (or auto-remove if no email).`,
        source: 'auto_learned',
        confidence: Math.min(99, 88 + existingStats.wafBlockCount * 4),
      });
      learnedAction = `Learned WAF bypass for ${domain}`;
      break;

    case 'signup_wall':
      existingStats.signupWallCount += 1;
      existingStats.failCount += 1;
      learnedRule = upsertLearnedRule(memory, {
        target: domain,
        action: 'bypass_to_email',
        summary: `${portalName} (${domain}) requires a separate external account signup. Skip portal form and send HR email + CV directly (auto-remove if no HR email exists).`,
        source: 'auto_learned',
        confidence: Math.min(98, 86 + existingStats.signupWallCount * 4),
      });
      learnedAction = `Learned signup-wall bypass for ${domain}`;
      break;

    case 'user_skipped':
    case 'user_removed':
    case 'user_dismissed': {
      // Dismissing a single lead card in Find Jobs means "not this job", never block the whole portal domain!
      if (input.eventType === 'user_dismissed') {
        break;
      }
      if (input.eventType === 'user_skipped') existingStats.userSkipCount += 1;
      else existingStats.userRemoveCount += 1;

      const totalManualRejects = existingStats.userSkipCount + existingStats.userRemoveCount;
      const isMajorConnectedPortal = ['linkedin.com', 'apna.co', 'naukri.com', 'internshala.com', 'shine.com'].includes(domain);
      if (!isMajorConnectedPortal && totalManualRejects >= 2 && existingStats.successCount === 0) {
        learnedRule = upsertLearnedRule(memory, {
          target: domain,
          action: 'auto_remove_dead_end',
          summary: `You canceled/removed ${totalManualRejects} jobs from ${portalName} (${domain}). Master Agent will now auto-skip or remove dead-end listings from this domain automatically.`,
          source: 'auto_learned',
          confidence: Math.min(97, 80 + totalManualRejects * 5),
        });
        learnedAction = `Auto-learned removal rule for ${domain}`;
      }
      break;
    }

    case 'qualification_skipped':
      memory.stats.qualificationSkippedCount += 1;
      learnedAction = `Skipped under-qualified role`;
      break;

    case 'suspicion_skipped':
      memory.stats.suspicionSkippedCount += 1;
      learnedAction = `Auto-skipped safety/suspicion notice`;
      break;

    case 'auto_removed':
      memory.stats.autoRemovedCount += 1;
      learnedAction = `Auto-removed dead-end on ${domain}`;
      break;

    case 'flagged':
      existingStats.failCount += 1;
      learnedAction = `Flagged ${domain} for manual check`;
      break;

    case 'failed': {
      existingStats.failCount += 1;
      const isMajorConnectedPortal = ['linkedin.com', 'apna.co', 'naukri.com', 'internshala.com', 'shine.com'].includes(domain);
      if (!isMajorConnectedPortal && existingStats.failCount >= 3 && existingStats.successCount === 0) {
        learnedRule = upsertLearnedRule(memory, {
          target: domain,
          action: 'bypass_to_email',
          summary: `${portalName} (${domain}) failed ${existingStats.failCount} consecutive times — bypass portal browser and try direct HR email first.`,
          source: 'auto_learned',
          confidence: 84,
        });
        learnedAction = `Learned failure bypass for ${domain}`;
      }
      break;
    }
  }

  memory.domainStats[domain] = existingStats;

  memory.recentEvents.unshift({
    id: `evt-${crypto.randomBytes(4).toString('hex')}`,
    timestamp: now,
    eventType: input.eventType,
    company: (input.company || 'Unknown Company').slice(0, 120),
    title: (input.title || 'Role').slice(0, 120),
    domain,
    portal: portalName,
    detail: (input.detail || '').slice(0, 240),
    learnedAction: learnedAction || undefined,
  });

  saveMemory(accountEmail, memory);
  return { memory, learnedRule };
}

export function evaluateMasterJobDecision(
  accountEmail: string | null | undefined,
  input: {
    url?: string;
    company?: string;
    title?: string;
    sourcePortal?: string;
    hasContactEmail?: boolean;
    connectedPortals?: string[];
  }
): MasterDecisionResult {
  const memory = loadMemory(accountEmail);
  const { domain, portalName, portalKey } = extractNormalizedDomain(input.url, input.sourcePortal);
  const connectedSet = new Set((input.connectedPortals || []).map((p) => p.toLowerCase().trim()));
  const hasEmail = Boolean(input.hasContactEmail);

  memory.stats.totalDecisions += 1;

  const portalReady = connectedSet.has(portalKey) || connectedSet.has(portalName.toLowerCase());

  // 1. Check user-taught rules first, then auto-learned rules (but NEVER auto-bypass a currently connected portal unless user explicitly taught it!)
  const matchingRule =
    memory.learnedRules.find(
      (r) =>
        r.source === 'user_taught' &&
        (r.target === domain || r.target === portalName.toLowerCase() || r.target === portalKey)
    ) ||
    memory.learnedRules.find(
      (r) =>
        (r.target === domain || r.target === portalName.toLowerCase() || r.target === portalKey) &&
        (!portalReady || r.action === 'prefer_portal')
    );

  if (matchingRule) {
    matchingRule.hitCount += 1;
    matchingRule.updatedAt = new Date().toISOString();

    if (matchingRule.action === 'auto_remove_dead_end') {
      if (hasEmail && memory.settings.autoBypassSignupWalls) {
        memory.stats.autoBypassedCount += 1;
        saveMemory(accountEmail, memory);
        return {
          decision: 'email_only_bypass',
          reason: `Master Agent rule: skipped ${portalName} portal form and routed straight to verified HR email.`,
          matchedRuleId: matchingRule.id,
          domain,
          portalName,
          confidence: matchingRule.confidence,
        };
      }
      if (memory.settings.autoRemoveDeadEnds) {
        memory.stats.autoRemovedCount += 1;
        saveMemory(accountEmail, memory);
        return {
          decision: 'auto_remove',
          reason: `Master Agent auto-removed dead-end job from ${portalName} (${domain}) based on learned memory (no HR email available).`,
          matchedRuleId: matchingRule.id,
          domain,
          portalName,
          confidence: matchingRule.confidence,
        };
      }
    }

    if (matchingRule.action === 'bypass_to_email' && memory.settings.autoBypassSignupWalls) {
      memory.stats.autoBypassedCount += 1;
      saveMemory(accountEmail, memory);
      return {
        decision: 'email_only_bypass',
        reason: `Master Agent bypassed ${portalName} (${domain}) browser wall — routing directly to HR email with tailored CV.`,
        matchedRuleId: matchingRule.id,
        domain,
        portalName,
        confidence: matchingRule.confidence,
      };
    }

    if (matchingRule.action === 'prefer_portal') {
      saveMemory(accountEmail, memory);
      return {
        decision: 'portal_and_email',
        reason: `Master Agent verified ${portalName} as a reliable connected portal — running full portal submit + HR email.`,
        matchedRuleId: matchingRule.id,
        domain,
        portalName,
        confidence: matchingRule.confidence,
      };
    }
  }

  // 2. Chromium browser auto-apply ONLY runs on LinkedIn, Naukri, and Apna.
  // All external company sites, local offices, and other job boards bypass Chromium straight to HR email + CV (or get flagged if no email).
  const isChromiumSupportedPortal =
    domain === 'linkedin.com' || domain === 'naukri.com' || domain === 'apna.co';

  if (!isChromiumSupportedPortal) {
    memory.stats.autoBypassedCount += 1;
    saveMemory(accountEmail, memory);
    return {
      decision: 'email_only_bypass',
      reason:
        domain === 'local-office' || !input.url || !input.url.trim()
          ? 'Local/direct listing without a portal form — routing to HR email + tailored CV.'
          : `${portalName} (${domain}) is outside the 3 Chromium portals (LinkedIn, Naukri, Apna) — routing via HR email + CV or manual flag.`,
      domain,
      portalName,
      confidence: 96,
    };
  }

  // 3. Check if an UNCONNECTED portal historically had signup/WAF failures
  const domainStat = memory.domainStats[domain];
  if (
    !portalReady &&
    domainStat &&
    (domainStat.wafBlockCount >= 1 || domainStat.signupWallCount >= 1) &&
    memory.settings.autoBypassSignupWalls
  ) {
    memory.stats.autoBypassedCount += 1;
    saveMemory(accountEmail, memory);
    return {
      decision: 'email_only_bypass',
      reason: `Master Agent remembered previous block/signup wall on ${domain} — bypassing Chromium straight to HR email.`,
      domain,
      portalName,
      confidence: 90,
    };
  }

  // 4. Default healthy path for LinkedIn / Naukri / Apna: Portal Apply -> HR Email
  saveMemory(accountEmail, memory);
  return {
    decision: 'portal_and_email',
    reason: portalReady
      ? `${portalName} is connected — running automatic portal application followed by HR email.`
      : `Attempting portal application on ${portalName} with hands-free fallback if blocked.`,
    domain,
    portalName,
    confidence: portalReady ? 92 : 78,
  };
}

export async function teachMasterAgentRule(
  accountEmail: string | null | undefined,
  instructionText: string
): Promise<{ memory: MasterAgentMemory; rule: MasterLearnedRule; parsedBy: string }> {
  const cleaned = instructionText.trim().slice(0, 400);
  if (!cleaned) {
    throw new Error('Please enter an instruction for the Master Agent.');
  }

  const memory = loadMemory(accountEmail);
  let target = 'unconnected_external';
  let action: MasterRuleAction = 'bypass_to_email';
  let summary = cleaned;
  let parsedBy = 'deterministic';

  // Try Free LLM API first (never touches Gemini when Free LLM API is configured or Gemini disabled)
  try {
    const llmRes = await callPrimaryLlmText({
      systemInstruction: `You convert a user's plain-English job automation rule into a strict JSON object for the Master Autopilot Agent.
Allowed actions:
- "prefer_portal": prioritize and apply on this portal/domain
- "bypass_to_email": skip the website's portal form and send direct HR email + CV instead
- "auto_remove_dead_end": automatically skip/cancel/remove jobs from this portal/domain when they require signup or fail
- "ask_user": pause and ask the user before proceeding

Return ONLY JSON:
{"target": "domain or portal name like linkedin.com, foundit.in, naukri.com, apna.co, or unconnected_external", "action": "prefer_portal|bypass_to_email|auto_remove_dead_end|ask_user", "summary": "Clear 1-sentence operational rule"}`,
      userPrompt: `User instruction: "${cleaned}"`,
      expectJson: true,
    });
    const stripped = llmRes.text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const first = stripped.indexOf('{');
    const last = stripped.lastIndexOf('}');
    const parsed = JSON.parse(first >= 0 && last > first ? stripped.slice(first, last + 1) : stripped) as {
      target?: string;
      action?: string;
      summary?: string;
    };
    if (parsed.target && typeof parsed.target === 'string') {
      target = parsed.target.trim().toLowerCase().replace(/^www\./, '');
    }
    if (
      parsed.action === 'prefer_portal' ||
      parsed.action === 'bypass_to_email' ||
      parsed.action === 'auto_remove_dead_end' ||
      parsed.action === 'ask_user'
    ) {
      action = parsed.action;
    }
    if (parsed.summary && typeof parsed.summary === 'string' && parsed.summary.trim().length > 5) {
      summary = parsed.summary.trim().slice(0, 240);
    }
    parsedBy = llmRes.provider;
  } catch {
    // Deterministic instant NLP fallback so teaching ALWAYS works even offline
    const lower = cleaned.toLowerCase();
    const domainMatch = lower.match(/\b([a-z0-9-]+\.(?:com|in|co|io|org|net|app))\b/);
    if (domainMatch) {
      target = domainMatch[1];
    } else if (lower.includes('linkedin')) {
      target = 'linkedin.com';
    } else if (lower.includes('foundit') || lower.includes('monster')) {
      target = 'foundit.in';
    } else if (lower.includes('naukri')) {
      target = 'naukri.com';
    } else if (lower.includes('apna')) {
      target = 'apna.co';
    } else if (lower.includes('internshala')) {
      target = 'internshala.com';
    } else if (lower.includes('shine')) {
      target = 'shine.com';
    } else if (lower.includes('indeed')) {
      target = 'indeed.com';
    }

    if (/\b(remove|delete|cancel|block|never apply|drop|ignore)\b/.test(lower)) {
      action = 'auto_remove_dead_end';
    } else if (/\b(prefer|prioritize|only apply|focus on|always use)\b/.test(lower)) {
      action = 'prefer_portal';
    } else if (/\b(ask|confirm|pause|manual)\b/.test(lower)) {
      action = 'ask_user';
    } else {
      action = 'bypass_to_email';
    }
  }

  const rule = upsertLearnedRule(memory, {
    target,
    action,
    summary,
    source: 'user_taught',
    confidence: 100,
  });
  saveMemory(accountEmail, memory);
  return { memory, rule, parsedBy };
}

const MONTH_INDEX: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

function parseDateTokenToMonths(token: string, isEnd: boolean): number | null {
  const clean = token.trim().toLowerCase().replace(/['']/g, '');
  if (!clean) return null;
  if (/\b(present|current|now|till\s*date|ongoing|today)\b/.test(clean)) {
    const now = new Date();
    return now.getFullYear() * 12 + now.getMonth();
  }
  const mmYyyy = clean.match(/^(0?[1-9]|1[0-2])[\/\-]((?:19|20)\d{2})$/);
  if (mmYyyy) {
    return Number(mmYyyy[2]) * 12 + (Number(mmYyyy[1]) - 1);
  }
  const monthYear = clean.match(/^([a-z]{3,9})[\s.,/-]*((?:19|20)?\d{2})$/);
  if (monthYear) {
    const mIdx = MONTH_INDEX[monthYear[1]];
    if (typeof mIdx === 'number') {
      let yr = Number(monthYear[2]);
      if (yr < 100) yr += 2000;
      return yr * 12 + mIdx;
    }
  }
  const yearOnly = clean.match(/^((?:19|20)\d{2})$/);
  if (yearOnly) {
    const yr = Number(yearOnly[1]);
    return yr * 12 + (isEnd ? 11 : 0);
  }
  return null;
}

export function computeCandidateExperienceYears(profile?: {
  summary?: string;
  rawCvText?: string;
  experiences?: Array<{ role?: string; company?: string; dates?: string; bullets?: string[] }>;
} | null): number {
  if (!profile) return 0;
  const exps = Array.isArray(profile.experiences) ? profile.experiences : [];
  let totalMonths = 0;
  let parsedAnyDates = false;

  for (const exp of exps) {
    const datesRaw = String(exp?.dates || '').trim();
    if (!datesRaw) continue;

    // Explicit duration like "(6 months)" or "(1.5 years)"
    const durYears = datesRaw.match(/(\d+(?:\.\d+)?)\s*(?:yr|year)s?/i);
    const durMonths = datesRaw.match(/(\d+(?:\.\d+)?)\s*(?:mo|month)s?/i);
    const rangeParts = datesRaw.split(/\s*(?:-|–|—|\bto\b)\s*/i);

    if (rangeParts.length >= 2) {
      const startM = parseDateTokenToMonths(rangeParts[0], false);
      const endM = parseDateTokenToMonths(rangeParts[1], true);
      if (startM !== null && endM !== null && endM >= startM) {
        totalMonths += Math.min(180, endM - startM + 1);
        parsedAnyDates = true;
        continue;
      }
    }

    if (durYears || durMonths) {
      totalMonths += Math.round((Number(durYears?.[1] || 0) * 12) + Number(durMonths?.[1] || 0));
      parsedAnyDates = true;
    }
  }

  if (parsedAnyDates) {
    return Math.round((totalMonths / 12) * 10) / 10;
  }

  // Fallback to explicit total experience mentioned in CV summary or rawCvText
  const combined = `${profile.summary || ''}\n${(profile.rawCvText || '').slice(0, 2500)}`;
  const expMention = combined.match(/\b(\d+(?:\.\d+)?)\s*\+?\s*(?:year|yr)s?\s*(?:of\s*)?(?:experience|exp)\b/i);
  if (expMention) {
    return Math.min(30, Number(expMention[1]) || 0);
  }
  const monthMention = combined.match(/\b(\d+)\s*(?:month)s?\s*(?:of\s*)?(?:experience|exp|internship)\b/i);
  if (monthMention) {
    return Math.round((Number(monthMention[1]) / 12) * 10) / 10;
  }

  // Undated experiences without explicit duration -> 0.5 yr per non-empty entry (capped conservatively)
  if (exps.length > 0) {
    return Math.round(Math.min(3, exps.length * 0.5) * 10) / 10;
  }
  return 0;
}

export interface QualificationCheckResult {
  qualified: boolean;
  candidateYears: number;
  requiredMinYears: number;
  reason: string;
  shortLabel: string;
}

export function evaluateCandidateQualification(params: {
  profile?: {
    summary?: string;
    rawCvText?: string;
    skills?: string[];
    experiences?: Array<{ role?: string; company?: string; dates?: string; bullets?: string[] }>;
    education?: Array<{ degree?: string; institution?: string; dates?: string; details?: string }>;
  } | null;
  jobTitle?: string;
  jobDescription?: string;
  requirements?: string[];
  livePageText?: string;
}): QualificationCheckResult {
  const candidateYears = computeCandidateExperienceYears(params.profile);
  const fullText = [
    params.jobTitle || '',
    params.jobDescription || '',
    ...(Array.isArray(params.requirements) ? params.requirements : []),
    params.livePageText || '',
  ]
    .filter(Boolean)
    .join('\n');

  if (!fullText.trim()) {
    return {
      qualified: true,
      candidateYears,
      requiredMinYears: 0,
      reason: 'No minimum experience barrier specified.',
      shortLabel: 'Qualified',
    };
  }

  // Strip company-history / age / warranty / bond phrases so they never trigger false experience blocks
  const sanitized = fullText
    .replace(/\b(?:founded|established|serving|in business|legacy|over|celebrating)\s+\d+\s*\+?\s*(?:year|yr)s?\b/gi, ' ')
    .replace(/\b(?:age|aged)\s*[:\-]?\s*\d+\s*(?:-|to|–)?\s*\d*\s*(?:year|yr)s?\b/gi, ' ')
    .replace(/\b(?:warranty|bond|contract|lock-in)\s*(?:of|for|:)?\s*\d+\s*(?:year|yr)s?\b/gi, ' ');

  const isExplicitlyFresherFriendly = /\b(fresher|freshers\s+(?:can\s+apply|welcome|eligible)|no\s+prior\s+experience|0\s*(?:-|to|–)\s*\d+\s*(?:year|yr)s?)\b/i.test(
    sanitized
  );

  const detectedMins: number[] = [];

  // Pattern A: "Experience: Minimum 1 Year" / "Experience required: 2+ years" / "Min 2 yrs"
  const patA =
    /(?:experience(?:\s*required)?\s*[:\-–]\s*(?:minimum|min\.?|at\s*least)?|(?:minimum|min\.?|at\s*least)\s*)(\d+(?:\.\d+)?)\s*\+?\s*(?:year|yr)s?\b/gi;
  for (const m of sanitized.matchAll(patA)) {
    const val = Number(m[1]);
    if (!Number.isNaN(val) && val > 0 && val <= 15) detectedMins.push(val);
  }

  // Pattern B: "2 - 5 years of experience" / "2 to 4 yrs exp"
  const patB =
    /\b(\d+(?:\.\d+)?)\s*(?:-|to|–)\s*(\d+(?:\.\d+)?)\s*(?:year|yr)s?(?:\s+of)?(?:\s+[a-z/]+){0,3}\s*(?:experience|exp)\b/gi;
  for (const m of sanitized.matchAll(patB)) {
    const low = Number(m[1]);
    if (!Number.isNaN(low) && low >= 0 && low <= 15) {
      detectedMins.push(low);
    }
  }

  // Pattern C: "2+ years of sales/customer/relevant experience"
  const patC =
    /\b(\d+(?:\.\d+)?)\s*\+\s*(?:year|yr)s?(?:\s+of)?(?:\s+[a-z/]+){0,3}\s*(?:experience|exp)\b/gi;
  for (const m of sanitized.matchAll(patC)) {
    const val = Number(m[1]);
    if (!Number.isNaN(val) && val > 0 && val <= 15) detectedMins.push(val);
  }

  // Pattern D: "requires 2 years experience" / "must have 3 years of experience"
  const patD =
    /\b(?:requires?|must\s+have|should\s+have|with)\s+(\d+(?:\.\d+)?)\s*\+?\s*(?:year|yr)s?(?:\s+of)?(?:\s+[a-z/]+){0,3}\s*(?:experience|exp)\b/gi;
  for (const m of sanitized.matchAll(patD)) {
    const val = Number(m[1]);
    if (!Number.isNaN(val) && val > 0 && val <= 15) detectedMins.push(val);
  }

  let requiredMinYears = 0;
  if (detectedMins.length > 0 && !detectedMins.includes(0) && !isExplicitlyFresherFriendly) {
    requiredMinYears = Math.max(...detectedMins);
  }

  // Allow tiny 0.25-year buffer (e.g., 10 months counts for 1 year), otherwise enforce strictly
  if (requiredMinYears > 0 && candidateYears + 0.25 < requiredMinYears) {
    const candLabel =
      candidateYears === 0 ? '0 yrs (Fresher)' : `${candidateYears} yr${candidateYears === 1 ? '' : 's'}`;
    return {
      qualified: false,
      candidateYears,
      requiredMinYears,
      reason: `Requires minimum ${requiredMinYears} yr${requiredMinYears === 1 ? '' : 's'} experience — your CV shows ${candLabel}.`,
      shortLabel: `Needs ${requiredMinYears}+ yrs (CV: ${candLabel})`,
    };
  }

  // Check strict regulated credential mismatches (never reject ordinary business/ops roles)
  const eduText = [
    ...(params.profile?.education || []).map((e) => `${e.degree || ''} ${e.details || ''}`),
    ...(params.profile?.skills || []),
    params.profile?.summary || '',
    (params.profile?.rawCvText || '').slice(0, 3000),
  ]
    .join(' ')
    .toLowerCase();

  const strictCredentials: Array<{ pattern: RegExp; hasPattern: RegExp; label: string }> = [
    {
      pattern: /\b(chartered accountant|ca\s+qualified|qualified\s+ca)\b/i,
      hasPattern: /\b(chartered accountant|ca\b|icai)\b/i,
      label: 'Chartered Accountant (CA)',
    },
    {
      pattern: /\b(mbbs|md\s+doctor|bams|bhms|registered\s+nurse|gnm\s+nursing)\b/i,
      hasPattern: /\b(mbbs|md|bams|bhms|nurse|nursing|gnm|bsc nursing)\b/i,
      label: 'Medical / Nursing License',
    },
    {
      pattern: /\b(llb\s+mandatory|enrolled\s+advocate|bar\s+council)\b/i,
      hasPattern: /\b(llb|llm|advocate|bar council)\b/i,
      label: 'Law Degree (LLB / Bar Council)',
    },
  ];

  for (const cred of strictCredentials) {
    if (cred.pattern.test(fullText) && !cred.hasPattern.test(eduText)) {
      return {
        qualified: false,
        candidateYears,
        requiredMinYears,
        reason: `Requires ${cred.label}, which is not on your CV.`,
        shortLabel: `Missing ${cred.label}`,
      };
    }
  }

  return {
    qualified: true,
    candidateYears,
    requiredMinYears,
    reason:
      requiredMinYears > 0
        ? `Matches requirement (${requiredMinYears}+ yrs req · CV has ${candidateYears} yrs).`
        : 'Meets role qualification requirements.',
    shortLabel:
      requiredMinYears > 0 ? `Qualified (${candidateYears} vs ${requiredMinYears}+ yrs)` : 'Qualified',
  };
}

export function recordLearnedBrowserAction(
  accountEmail: string | null | undefined,
  input: {
    url: string;
    pageTitle?: string;
    tag: string;
    role?: string;
    text?: string;
    label?: string;
    placeholder?: string;
    name?: string;
    actionType: 'click' | 'type';
    sampleValue?: string;
  }
): LearnedBrowserAction | null {
  const cleanText = String(input.text || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const cleanLabel = String(input.label || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const cleanName = String(input.name || '').trim().slice(0, 80);
  const cleanPlaceholder = String(input.placeholder || '').trim().slice(0, 100);

  if (!cleanText && !cleanLabel && !cleanName && !cleanPlaceholder) {
    return null;
  }

  const memory = loadMemory(accountEmail);
  const { domain } = extractNormalizedDomain(input.url);
  let urlPattern = '/';
  try {
    urlPattern = new URL(input.url).pathname.slice(0, 80) || '/';
  } catch {
    urlPattern = '/';
  }

  const now = new Date().toISOString();
  const existing = memory.learnedBrowserActions.find(
    (a) =>
      a.domain === domain &&
      a.actionType === input.actionType &&
      a.text.toLowerCase() === cleanText.toLowerCase() &&
      a.label.toLowerCase() === cleanLabel.toLowerCase()
  );

  if (existing) {
    existing.hitCount += 1;
    existing.updatedAt = now;
    if (input.sampleValue && input.actionType === 'type') {
      existing.sampleValue = input.sampleValue.slice(0, 120);
    }
    saveMemory(accountEmail, memory);
    return existing;
  }

  const entry: LearnedBrowserAction = {
    id: `act-${crypto.randomBytes(4).toString('hex')}`,
    domain,
    urlPattern,
    pageTitleHint: String(input.pageTitle || '').slice(0, 100),
    tag: String(input.tag || 'button').toLowerCase().slice(0, 24),
    role: String(input.role || '').toLowerCase().slice(0, 32),
    text: cleanText,
    label: cleanLabel,
    placeholder: cleanPlaceholder,
    name: cleanName,
    actionType: input.actionType,
    sampleValue: input.sampleValue ? input.sampleValue.slice(0, 120) : undefined,
    hitCount: 1,
    createdAt: now,
    updatedAt: now,
  };

  memory.learnedBrowserActions.unshift(entry);
  memory.learnedBrowserActions = memory.learnedBrowserActions.slice(0, 80);
  saveMemory(accountEmail, memory);
  return entry;
}

export function getLearnedBrowserActionsForDomain(
  accountEmail: string | null | undefined,
  url: string
): LearnedBrowserAction[] {
  const memory = loadMemory(accountEmail);
  const { domain } = extractNormalizedDomain(url);
  return (memory.learnedBrowserActions || []).filter((a) => a.domain === domain);
}

export function saveMasterRunReport(
  accountEmail: string | null | undefined,
  reportInput: Omit<MasterRunReport, 'id'>
): MasterAgentMemory {
  const memory = loadMemory(accountEmail);
  const report: MasterRunReport = {
    id: `run-${crypto.randomBytes(5).toString('hex')}`,
    ...reportInput,
    items: Array.isArray(reportInput.items) ? reportInput.items.slice(0, 80) : [],
  };
  memory.lastRunReport = report;
  memory.runHistory = [report, ...(memory.runHistory || [])].slice(0, 10);
  saveMemory(accountEmail, memory);
  return memory;
}

