import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  discoverJobs,
  draftApplicationPackage,
  evaluateJobFit,
  findCompanyContact,
  generateInterviewPrep,
  ingestJobFromUrl,
  parseJobFromText,
  parseProfileFromCv,
  reviewApplicationPackage,
  reviseApplicationPackage,
} from './server/pipelineStages.ts';
import {
  getActiveProviderInfo,
  getFreeLlmConfig,
  getLlmSettingsSummary,
  getLlmUsageSnapshot,
  hasGeminiKey,
  mapGeminiError,
  pingFreeLlmHealth,
  updateLlmSettings,
  type PrimaryLlmPreference,
} from './server/geminiClient.ts';
import { generatePackagePdfBuffer, sanitizePdfFilename, type PdfExportKind } from './server/pdfGenerator.ts';
import {
  getSmtpStatus,
  sendApplicationEmail,
  sendFollowUpEmail,
  verifySmtpConnection,
} from './server/emailService.ts';
import { getScraperStatus } from './server/jobScraperService.ts';
import {
  clearSavedMapsOffices,
  deleteSavedMapsOffice,
  formatMapsOfficesCsv,
  generateCallPrepScript,
  getBackgroundMapsScrapeStatus,
  loadSavedMapsOffices,
  pauseBackgroundMapsScrape,
  resumeBackgroundMapsScrape,
  runLiveKolkataMapsScrape,
  startBackgroundMapsScrape,
  stopBackgroundMapsScrape,
  undoClearMapsOffices,
  updateSavedMapsOfficeOutreach,
  type KolkataZoneId,
} from './server/mapsLiveScraperService.ts';
import {
  approveAgentPendingAction,
  autoConnectPortalSession,
  clearAllPortalVaultCredentials,
  clearPersistentPortalCookies,
  closeAgentSession,
  deletePortalVaultCredentials,
  forceStopAllAgentSessions,
  getAgentSessionSnapshot,
  getBrowserAgentStatus,
  getConnectedPortalSessions,
  importPortalSessionCookies,
  interactWithAgentSession,
  resumeAgentSession,
  saveAndVerifyPortalSessions,
  savePortalVaultCredentials,
  startBrowserAgentSession,
  stopAgentSession,
  type PortalLoginKey,
} from './server/browserAgentService.ts';
import {
  buildChromeCompanionExtensionZip,
  issueSyncPairingToken,
  verifySyncPairingToken,
} from './server/chromeExtensionBuilder.ts';
import { generateApplicationsExcelBuffer } from './server/excelExporter.ts';
import {
  clearDiscoveryHistory,
  getDiscoveryHistorySummary,
  recordDiscoveryHistoryBatch,
  type DiscoveryHistoryStatus,
} from './server/discoveryLogService.ts';
import { normalizeAccountEmail } from './server/userIsolation.ts';
import {
  deleteMasterAgentRule,
  evaluateCandidateQualification,
  evaluateMasterJobDecision,
  getMasterAgentMemory,
  recordMasterAgentEvent,
  resetMasterAgentMemory,
  saveMasterRunReport,
  teachMasterAgentRule,
  updateMasterAgentSettings,
  type MasterEventType,
  type MasterRunReportJobItem,
} from './server/masterAgentService.ts';
import {
  appendBackendLog,
  clearBackendLogs,
  formatBackendLogsForDownload,
  getBackendLogs,
  type BackendEmailStatus,
  type BackendLogCategory,
  type BackendLogLevel,
  type BackendPortalStatus,
} from './server/logService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Guard against stray Playwright/network rejections crashing the Node process (prevents 502 Bad Gateway)
process.on('unhandledRejection', (reason) => {
  console.error('[server] Caught unhandled promise rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[server] Caught uncaught exception:', err);
});

export async function createCadenceApp() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '2mb' }));

  app.get(
    '/api/settings/llm',
    wrapStage(async () => {
      return getLlmSettingsSummary();
    })
  );

  app.post(
    '/api/settings/llm',
    wrapStage(async (req) => {
      const b = req.body ?? {};
      const summary = updateLlmSettings({
        primaryProviderPreference:
          typeof b.primaryProviderPreference === 'string'
            ? (b.primaryProviderPreference as PrimaryLlmPreference)
            : undefined,
        freeLlmApiKey: typeof b.freeLlmApiKey === 'string' ? b.freeLlmApiKey : undefined,
        freeLlmBaseUrl: typeof b.freeLlmBaseUrl === 'string' ? b.freeLlmBaseUrl : undefined,
        cloudflareTunnelUrl: typeof b.cloudflareTunnelUrl === 'string' ? b.cloudflareTunnelUrl : undefined,
        freeLlmModel: typeof b.freeLlmModel === 'string' ? b.freeLlmModel : undefined,
        openRouterApiKey: typeof b.openRouterApiKey === 'string' ? b.openRouterApiKey : undefined,
        openRouterModel: typeof b.openRouterModel === 'string' ? b.openRouterModel : undefined,
        geminiApiKey: typeof b.geminiApiKey === 'string' ? b.geminiApiKey : undefined,
        disableGeminiFallback:
          typeof b.disableGeminiFallback === 'boolean' ? b.disableGeminiFallback : undefined,
      });
      if (b.runHealthTest === true) {
        const ping = await pingFreeLlmHealth();
        return { ...getLlmSettingsSummary(), healthTest: ping };
      }
      return summary;
    })
  );

  // Modular pipeline metadata endpoint (useful for future modulation & diagnostics)
  app.get('/api/pipeline/modules', (_req, res) => {
    const provider = getActiveProviderInfo();
    const freeCfg = (() => {
      try {
        return getFreeLlmConfig();
      } catch {
        return null;
      }
    })();
    res.json({
      provider: provider.primaryProvider,
      groundingProvider: provider.groundingProvider,
      model: provider.model,
      geminiConfigured: hasGeminiKey(),
      geminiDisabled: provider.geminiDisabled,
      openRouterConfigured: provider.openRouterConfigured,
      freeLlmConfigured: Boolean(freeCfg),
      freeLlmModel: freeCfg?.model || null,
      freeLlmBaseUrl: provider.freeLlmBaseUrl,
      llmUsage: getLlmUsageSnapshot(),
      smtp: getSmtpStatus(),
      scraper: getScraperStatus(),
      browserAgent: getBrowserAgentStatus(),
      googleMapsKeyConfigured: Boolean(process.env.VITE_GOOGLE_MAPS_API_KEY?.trim() || process.env.GOOGLE_MAPS_API_KEY?.trim()),
      stages: [
        { id: 'profile-parse', endpoint: '/api/pipeline/profile-parse', label: 'Profile Parser (/setup)' },
        { id: 'discover', endpoint: '/api/pipeline/discover', label: 'CV-Matched Kolkata, Google Maps & Remote Scraper (/scrape)' },
        { id: 'ingest-url', endpoint: '/api/pipeline/ingest-url', label: 'URL & JSON-LD Extractor (/scrape)' },
        { id: 'parse-text', endpoint: '/api/pipeline/parse-text', label: 'Raw Description Intake (/scrape)' },
        { id: 'evaluate', endpoint: '/api/pipeline/evaluate', label: 'Hard-Gate Fit Ranker (/rank)' },
        { id: 'draft', endpoint: '/api/pipeline/draft', label: 'Drafter Agent (/apply)' },
        { id: 'review', endpoint: '/api/pipeline/review', label: 'Reviewer & Company Research Agent (/apply)' },
        { id: 'revise', endpoint: '/api/pipeline/revise', label: 'Revision Merger (/apply)' },
        { id: 'interview-prep', endpoint: '/api/pipeline/interview-prep', label: 'Interview Prep Generator (/interview)' },
        { id: 'export-pdf', endpoint: '/api/pipeline/export-pdf', label: 'ATS Vector PDF Generator' },
        { id: 'export-excel', endpoint: '/api/pipeline/export-excel', label: 'Excel (.xlsx) Application & Follow-Up Tracker' },
        { id: 'send-email', endpoint: '/api/pipeline/send-email', label: 'Gmail / SMTP Cover Letter & CV Dispatch' },
        { id: 'find-contact', endpoint: '/api/pipeline/find-contact', label: 'Company Email & Phone Finder' },
        { id: 'browser-agent', endpoint: '/api/agent/session/start', label: 'Persistent Non-Incognito Browser Agent & Portal Auto-Apply' },
      ],
    });
  });

  function wrapStage(handler: (req: express.Request) => Promise<unknown>) {
    return async (req: express.Request, res: express.Response) => {
      const started = Date.now();
      try {
        const result = await handler(req);
        res.json({ ok: true, durationMs: Date.now() - started, data: result });
      } catch (err) {
        const mapped = mapGeminiError(err);
        res.status(mapped.status).json({
          ok: false,
          error: mapped.message,
          code: mapped.code,
          durationMs: Date.now() - started,
        });
      }
    };
  }

  app.get(
    '/api/llm/usage',
    wrapStage(async () => getLlmUsageSnapshot())
  );

  app.post(
    '/api/llm/ping',
    wrapStage(async () => pingFreeLlmHealth())
  );

  app.post(
    '/api/pipeline/profile-parse',
    wrapStage(async (req) => {
      const { rawCvText } = req.body ?? {};
      return parseProfileFromCv(typeof rawCvText === 'string' ? rawCvText : '');
    })
  );

  function getRequestAccountEmail(req: express.Request): string {
    const headerVal = typeof req.headers['x-account-email'] === 'string' ? req.headers['x-account-email'] : '';
    const bodyVal = typeof req.body?.accountEmail === 'string' ? req.body.accountEmail : '';
    const profileVal = typeof req.body?.profile?.email === 'string' ? req.body.profile.email : '';
    const queryVal =
      typeof req.query?.accountEmail === 'string'
        ? req.query.accountEmail
        : typeof req.query?.email === 'string'
          ? req.query.email
          : '';
    return normalizeAccountEmail(headerVal || bodyVal || queryVal || profileVal);
  }

  app.post(
    '/api/pipeline/discover',
    wrapStage(async (req) => {
      const {
        roleQuery,
        location,
        workMode,
        keywords,
        portalUrls,
        profile,
        sourceMode,
        includeRemoteInternational,
        page,
        excludeKeys,
        freshOnly,
        allowedPortals,
        strictConnectedOnly,
      } = req.body ?? {};
      const validSourceMode =
        sourceMode === 'kolkata_only' || sourceMode === 'google_maps' ? sourceMode : 'all';
      return discoverJobs({
        roleQuery: typeof roleQuery === 'string' ? roleQuery : '',
        location: typeof location === 'string' ? location : '',
        workMode: typeof workMode === 'string' ? workMode : 'Any',
        keywords: typeof keywords === 'string' ? keywords : '',
        portalUrls: Array.isArray(portalUrls) ? portalUrls : undefined,
        profile: profile && typeof profile === 'object' ? profile : undefined,
        sourceMode: validSourceMode,
        includeRemoteInternational: includeRemoteInternational !== false,
        page: Number(page) || 1,
        excludeKeys: Array.isArray(excludeKeys) ? excludeKeys : undefined,
        freshOnly: freshOnly !== false,
        allowedPortals: Array.isArray(allowedPortals) ? (allowedPortals as PortalLoginKey[]) : undefined,
        strictConnectedOnly: strictConnectedOnly !== false,
        accountEmail: getRequestAccountEmail(req) || undefined,
      });
    })
  );

  // Persistent per-user discovery & application history log (prevents repeating seen/applied company+role pairs)
  app.get(
    '/api/discovery/history',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      const summary = getDiscoveryHistorySummary(accountEmail);
      return {
        totalTracked: summary.total,
        appliedCount: summary.counts.applied,
        queuedCount: summary.counts.queued,
        seenCount: summary.counts.seen,
        dismissedCount: summary.counts.dismissed,
        updatedAt: summary.recent[0]?.updatedAt || '',
      };
    })
  );

  app.post(
    '/api/discovery/history/record',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      const rawStatus = typeof req.body?.status === 'string' ? req.body.status.trim().toLowerCase() : 'seen';
      const validStatuses: DiscoveryHistoryStatus[] = ['seen', 'queued', 'applied', 'dismissed'];
      const status: DiscoveryHistoryStatus = validStatuses.includes(rawStatus as DiscoveryHistoryStatus)
        ? (rawStatus as DiscoveryHistoryStatus)
        : 'seen';
      const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 200) : [];
      const res = recordDiscoveryHistoryBatch(accountEmail, items, status);
      return { recorded: res.recorded, totalTracked: res.totalEntries };
    })
  );

  app.post(
    '/api/discovery/history/clear',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      const keepApplied = req.body?.keepApplied === true;
      const res = clearDiscoveryHistory(accountEmail, keepApplied ? 'seen_only' : 'all');
      return { removedCount: res.cleared, remainingCount: res.remaining };
    })
  );

  app.post(
    '/api/pipeline/ingest-url',
    wrapStage(async (req) => {
      const { url } = req.body ?? {};
      return ingestJobFromUrl(typeof url === 'string' ? url : '');
    })
  );

  app.post(
    '/api/pipeline/parse-text',
    wrapStage(async (req) => {
      const { rawText, sourceUrl } = req.body ?? {};
      return parseJobFromText(
        typeof rawText === 'string' ? rawText : '',
        typeof sourceUrl === 'string' ? sourceUrl : undefined
      );
    })
  );

  app.post(
    '/api/pipeline/find-contact',
    wrapStage(async (req) => {
      const { company, title, sourceUrl, description, location } = req.body ?? {};
      return findCompanyContact({
        company: typeof company === 'string' ? company : '',
        title: typeof title === 'string' ? title : '',
        sourceUrl: typeof sourceUrl === 'string' ? sourceUrl : '',
        description: typeof description === 'string' ? description : '',
        location: typeof location === 'string' ? location : '',
      });
    })
  );

  app.post(
    '/api/pipeline/evaluate',
    wrapStage(async (req) => {
      const { profile, job } = req.body ?? {};
      if (!profile || !job) {
        throw mapGeminiError(new Error('Both candidate profile and job data are required for evaluation.'));
      }
      return evaluateJobFit(profile, job);
    })
  );

  app.post(
    '/api/pipeline/draft',
    wrapStage(async (req) => {
      const { profile, job, evaluation } = req.body ?? {};
      if (!profile || !job) {
        throw mapGeminiError(new Error('Both candidate profile and job data are required to draft documents.'));
      }
      return draftApplicationPackage(profile, job, evaluation);
    })
  );

  app.post(
    '/api/pipeline/review',
    wrapStage(async (req) => {
      const { profile, job, tailoredPackage } = req.body ?? {};
      if (!profile || !job || !tailoredPackage) {
        throw mapGeminiError(new Error('Profile, job, and tailored draft are required for reviewer audit.'));
      }
      return reviewApplicationPackage(profile, job, tailoredPackage);
    })
  );

  app.post(
    '/api/pipeline/revise',
    wrapStage(async (req) => {
      const { profile, job, tailoredPackage, reviewAudit, extraInstructions } = req.body ?? {};
      if (!profile || !job || !tailoredPackage || !reviewAudit) {
        throw mapGeminiError(new Error('Missing draft or review audit for revision.'));
      }
      return reviseApplicationPackage(
        profile,
        job,
        tailoredPackage,
        reviewAudit,
        typeof extraInstructions === 'string' ? extraInstructions : undefined
      );
    })
  );

  app.post(
    '/api/pipeline/interview-prep',
    wrapStage(async (req) => {
      const { profile, job, tailoredPackage, reviewAudit } = req.body ?? {};
      if (!profile || !job) {
        throw mapGeminiError(new Error('Profile and job data are required for interview preparation.'));
      }
      return generateInterviewPrep(profile, job, tailoredPackage, reviewAudit);
    })
  );

  app.post('/api/pipeline/export-pdf', async (req, res) => {
    try {
      const { tailoredPackage, kind, jobTitle, company } = req.body ?? {};
      if (!tailoredPackage || !tailoredPackage.cv) {
        res.status(400).json({ ok: false, error: 'A tailored application package is required to generate PDF.' });
        return;
      }
      const validKind: PdfExportKind =
        kind === 'coverLetter' || kind === 'both' ? kind : 'cv';
      const safeCompany = typeof company === 'string' ? company : 'Company';
      const safeTitle = typeof jobTitle === 'string' ? jobTitle : 'Role';
      const pdfBuffer = await generatePackagePdfBuffer({
        tailoredPackage,
        kind: validKind,
        jobTitle: safeTitle,
        company: safeCompany,
      });

      const suffix = validKind === 'cv' ? 'CV' : validKind === 'coverLetter' ? 'Cover_Letter' : 'Application_Pack';
      const filename = sanitizePdfFilename([tailoredPackage.cv.fullName || 'Candidate', suffix, safeCompany]);

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(pdfBuffer);
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ ok: false, error: mapped.message, code: mapped.code });
    }
  });

  app.post('/api/pipeline/export-excel', async (req, res) => {
    try {
      const { jobs, followUpRecords, candidateName } = req.body ?? {};
      if (!Array.isArray(jobs)) {
        res.status(400).json({ ok: false, error: 'Jobs array is required to generate Excel export.' });
        return;
      }
      const safeJobs = jobs.slice(0, 500);
      const xlsxBuffer = await generateApplicationsExcelBuffer({
        jobs: safeJobs,
        followUpRecords: followUpRecords && typeof followUpRecords === 'object' ? followUpRecords : {},
        candidateName: typeof candidateName === 'string' ? candidateName : '',
      });
      const safePrefix = (typeof candidateName === 'string' ? candidateName : 'AI_Career')
        .replace(/[^a-zA-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40) || 'AI_Career';
      const today = new Date().toISOString().slice(0, 10);
      const filename = `${safePrefix}_Applications_Tracker_${today}.xlsx`;

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(xlsxBuffer);
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ ok: false, error: mapped.message, code: mapped.code });
    }
  });

  app.post(
    '/api/pipeline/test-smtp',
    wrapStage(async () => {
      return verifySmtpConnection();
    })
  );

  app.post(
    '/api/pipeline/send-email',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      const {
        to,
        cc,
        replyTo,
        subject,
        customMessage,
        attachCv,
        attachCoverLetter,
        jobTitle,
        company,
        tailoredPackage,
      } = req.body ?? {};
      if (!tailoredPackage || !tailoredPackage.cv) {
        throw mapGeminiError(new Error('Tailored CV and cover letter are required before sending.'));
      }
      const cleanCompany = typeof company === 'string' ? company : 'Company';
      const cleanTitle = typeof jobTitle === 'string' ? jobTitle : 'Role';
      const cleanTo = typeof to === 'string' ? to : '';
      try {
        const res = await sendApplicationEmail({
          to: cleanTo,
          cc: typeof cc === 'string' ? cc : undefined,
          replyTo: typeof replyTo === 'string' ? replyTo : undefined,
          subject: typeof subject === 'string' ? subject : '',
          customMessage: typeof customMessage === 'string' ? customMessage : undefined,
          attachCv: attachCv !== false,
          attachCoverLetter: Boolean(attachCoverLetter),
          jobTitle: cleanTitle,
          company: cleanCompany,
          tailoredPackage,
        });
        appendBackendLog(accountEmail, {
          category: 'email_dispatch',
          level: 'success',
          company: cleanCompany,
          title: cleanTitle,
          portal: 'Direct Email',
          portalStatus: 'none',
          emailStatus: 'sent',
          emailFrom: res.from,
          emailTo: res.to,
          emailMessageId: res.messageId,
          summary: `Sent tailored CV email to ${res.to} from ${res.from}.`,
          backendDetail: `SMTP OK · Message-ID: ${res.messageId || 'accepted'} · Attachments: ${(res.attachments || []).join(', ') || 'none'}`,
        });
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'SMTP delivery failed';
        appendBackendLog(accountEmail, {
          category: 'email_dispatch',
          level: 'error',
          company: cleanCompany,
          title: cleanTitle,
          portal: 'Direct Email',
          portalStatus: 'none',
          emailStatus: 'failed',
          emailTo: cleanTo,
          summary: `Failed to email ${cleanTo || 'HR'}: ${msg}`,
          backendDetail: `SMTP Error: ${msg}`,
        });
        throw err;
      }
    })
  );

  app.post(
    '/api/pipeline/send-follow-up',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      const {
        to,
        replyTo,
        subject,
        customMessage,
        candidateName,
        candidateHeadline,
        candidateContactLine,
        candidatePhone,
        jobTitle,
        company,
        appliedDate,
        followUpNumber,
        attachCv,
        tailoredPackage,
      } = req.body ?? {};
      const cleanCompany = typeof company === 'string' ? company : 'Company';
      const cleanTitle = typeof jobTitle === 'string' ? jobTitle : 'Role';
      const cleanTo = typeof to === 'string' ? to : '';
      try {
        const res = await sendFollowUpEmail({
          to: cleanTo,
          replyTo: typeof replyTo === 'string' ? replyTo : undefined,
          subject: typeof subject === 'string' ? subject : undefined,
          customMessage: typeof customMessage === 'string' ? customMessage : undefined,
          candidateName: typeof candidateName === 'string' ? candidateName : '',
          candidateHeadline: typeof candidateHeadline === 'string' ? candidateHeadline : undefined,
          candidateContactLine: typeof candidateContactLine === 'string' ? candidateContactLine : undefined,
          candidatePhone: typeof candidatePhone === 'string' ? candidatePhone : undefined,
          jobTitle: cleanTitle,
          company: cleanCompany,
          appliedDate: typeof appliedDate === 'string' ? appliedDate : undefined,
          followUpNumber: Number(followUpNumber) || 1,
          attachCv: Boolean(attachCv),
          tailoredPackage: tailoredPackage && typeof tailoredPackage === 'object' ? tailoredPackage : null,
        });
        appendBackendLog(accountEmail, {
          category: 'email_dispatch',
          level: 'success',
          company: cleanCompany,
          title: cleanTitle,
          portal: 'Follow-Up Email',
          portalStatus: 'none',
          emailStatus: 'sent',
          emailFrom: res.from,
          emailTo: res.to,
          emailMessageId: res.messageId,
          summary: `Follow-up #${Number(followUpNumber) || 1} sent to ${res.to} from ${res.from}.`,
          backendDetail: `SMTP Follow-Up OK · Message-ID: ${res.messageId || 'accepted'}`,
        });
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Follow-up SMTP failed';
        appendBackendLog(accountEmail, {
          category: 'email_dispatch',
          level: 'error',
          company: cleanCompany,
          title: cleanTitle,
          portal: 'Follow-Up Email',
          portalStatus: 'none',
          emailStatus: 'failed',
          emailTo: cleanTo,
          summary: `Follow-up email to ${cleanTo || 'HR'} failed: ${msg}`,
          backendDetail: `SMTP Follow-Up Error: ${msg}`,
        });
        throw err;
      }
    })
  );

  // =========================================================================
  // AGENTIC BROWSER ENGINE ROUTES (Priority-2 Portal Apply & Custom Web Tasks)
  // =========================================================================
  app.get('/api/agent/status', (_req, res) => {
    res.json({ ok: true, data: getBrowserAgentStatus() });
  });

  app.get('/api/agent/portals', async (req, res) => {
    try {
      const accountEmail = getRequestAccountEmail(req);
      const portals = await getConnectedPortalSessions(accountEmail || undefined);
      res.json({ ok: true, data: portals });
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ ok: false, error: mapped.message, code: mapped.code });
    }
  });

  app.post(
    '/api/agent/portals/save',
    wrapStage(async (req) => {
      const allowedKeys: PortalLoginKey[] = ['google', 'linkedin', 'naukri', 'shine', 'apna', 'internshala'];
      const rawKey = typeof req.body?.portalKey === 'string' ? req.body.portalKey.trim().toLowerCase() : '';
      const validKey = allowedKeys.includes(rawKey as PortalLoginKey) ? (rawKey as PortalLoginKey) : undefined;
      const accountEmail = getRequestAccountEmail(req) || undefined;
      return saveAndVerifyPortalSessions(validKey, accountEmail);
    })
  );

  app.post('/api/agent/portals/auto-login', async (req, res) => {
    const started = Date.now();
    const allowedKeys: PortalLoginKey[] = ['google', 'linkedin', 'naukri', 'shine', 'apna', 'internshala'];
    const rawKey = typeof req.body?.portalKey === 'string' ? req.body.portalKey.trim().toLowerCase() : '';
    if (!allowedKeys.includes(rawKey as PortalLoginKey)) {
      res.status(400).json({ ok: false, error: 'Invalid portal key.' });
      return;
    }
    try {
      const accountEmail = getRequestAccountEmail(req) || undefined;
      const data = await autoConnectPortalSession({
        portalKey: rawKey as PortalLoginKey,
        identifier: typeof req.body?.identifier === 'string' ? req.body.identifier.slice(0, 254) : undefined,
        password: typeof req.body?.password === 'string' ? req.body.password.slice(0, 256) : undefined,
        accountEmail,
      });
      res.json({ ok: true, durationMs: Date.now() - started, data });
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ ok: false, error: mapped.message, code: mapped.code });
    }
  });

  app.post('/api/agent/credentials', async (req, res) => {
    const started = Date.now();
    const allowedKeys: PortalLoginKey[] = ['google', 'linkedin', 'naukri', 'shine', 'apna', 'internshala'];
    const rawKey = typeof req.body?.portalKey === 'string' ? req.body.portalKey.trim().toLowerCase() : '';
    if (!allowedKeys.includes(rawKey as PortalLoginKey)) {
      res.status(400).json({ ok: false, error: 'Invalid portal key.' });
      return;
    }
    try {
      const accountEmail = getRequestAccountEmail(req) || undefined;
      const summary = savePortalVaultCredentials({
        portalKey: rawKey as PortalLoginKey,
        identifier: typeof req.body?.identifier === 'string' ? req.body.identifier.slice(0, 254) : '',
        password: typeof req.body?.password === 'string' ? req.body.password.slice(0, 256) : undefined,
        accountEmail,
      });
      const portals = await getConnectedPortalSessions(accountEmail);
      res.json({ ok: true, durationMs: Date.now() - started, data: { summary, portals } });
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ ok: false, error: mapped.message, code: mapped.code });
    }
  });

  app.delete('/api/agent/credentials/:portalKey', async (req, res) => {
    const allowedKeys: PortalLoginKey[] = ['google', 'linkedin', 'naukri', 'shine', 'apna', 'internshala'];
    const rawKey = String(req.params.portalKey || '').trim().toLowerCase();
    if (!allowedKeys.includes(rawKey as PortalLoginKey)) {
      res.status(400).json({ ok: false, error: 'Invalid portal key.' });
      return;
    }
    const accountEmail = getRequestAccountEmail(req) || undefined;
    const result = deletePortalVaultCredentials(rawKey as PortalLoginKey, accountEmail);
    res.json({ ok: true, data: result });
  });

  app.post(
    '/api/agent/credentials/clear',
    wrapStage(async (req) => clearAllPortalVaultCredentials(getRequestAccountEmail(req) || undefined))
  );

  app.post(
    '/api/agent/portals/clear',
    wrapStage(async (req) => {
      const allowedKeys: PortalLoginKey[] = ['google', 'linkedin', 'naukri', 'shine', 'apna', 'internshala'];
      const rawKey = typeof req.body?.portalKey === 'string' ? req.body.portalKey.trim().toLowerCase() : '';
      const validKey = allowedKeys.includes(rawKey as PortalLoginKey) ? (rawKey as PortalLoginKey) : undefined;
      return clearPersistentPortalCookies(validKey, getRequestAccountEmail(req) || undefined);
    })
  );

  // Main Chrome Browser Companion Extension v2.0 + 7-Day User-Bound Pairing Token + Direct Session Import
  app.post('/api/agent/sync-token', (req, res) => {
    const accountEmail = getRequestAccountEmail(req);
    const issued = issueSyncPairingToken(accountEmail);
    res.json({ ok: true, data: issued });
  });

  function resolveExtensionOrigin(req: express.Request, bodyOrigin?: unknown): string {
    if (typeof bodyOrigin === 'string') {
      const trimmed = bodyOrigin.trim().replace(/\/+$/, '');
      if (/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(trimmed)) {
        return trimmed;
      }
    }
    const headerOrigin = String(req.headers.origin || '').trim().replace(/\/+$/, '');
    if (/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(headerOrigin)) {
      return headerOrigin;
    }
    const forwardedProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
      .split(',')[0]
      .trim();
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000')
      .split(',')[0]
      .trim();
    return `${forwardedProto === 'http' || forwardedProto === 'https' ? forwardedProto : 'https'}://${host}`;
  }

  app.get('/api/agent/extension.zip', async (req, res) => {
    try {
      const accountEmail = getRequestAccountEmail(req);
      const appOrigin = resolveExtensionOrigin(req);
      const issued = issueSyncPairingToken(accountEmail);
      const zipBuf = await buildChromeCompanionExtensionZip({
        appOrigin,
        syncToken: issued.token,
        accountEmail,
      });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Length', String(zipBuf.length));
      res.setHeader('Content-Disposition', 'attachment; filename="ai-chrome-sync-v2.zip"');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(zipBuf);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to build Chrome Sync extension archive.',
      });
    }
  });

  app.post('/api/agent/extension-bundle', async (req, res) => {
    try {
      const accountEmail = getRequestAccountEmail(req);
      const appOrigin = resolveExtensionOrigin(req, req.body?.appOrigin);
      const issued = issueSyncPairingToken(accountEmail);
      const zipBuf = await buildChromeCompanionExtensionZip({
        appOrigin,
        syncToken: issued.token,
        accountEmail,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        data: {
          filename: 'ai-chrome-sync-v2.zip',
          mimeType: 'application/zip',
          byteLength: zipBuf.length,
          base64: zipBuf.toString('base64'),
        },
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to package Chrome Sync extension.',
      });
    }
  });

  app.options('/api/agent/sync-ping', (req, res) => {
    const origin = String(req.headers.origin || '');
    if (origin.startsWith('chrome-extension://')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Sync-Token, X-Account-Email');
      res.setHeader('Vary', 'Origin');
    }
    res.status(204).end();
  });

  app.get('/api/agent/sync-ping', (req, res) => {
    const origin = String(req.headers.origin || '');
    if (origin.startsWith('chrome-extension://')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, service: 'ai-career-sync', version: '2.1.0' });
  });

  app.options('/api/agent/portals/import-cookies', (req, res) => {
    const origin = String(req.headers.origin || '');
    if (origin.startsWith('chrome-extension://')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Sync-Token, X-Account-Email');
      res.setHeader('Vary', 'Origin');
    }
    res.status(204).end();
  });

  app.post('/api/agent/portals/import-cookies', async (req, res) => {
    const started = Date.now();
    const origin = String(req.headers.origin || '');
    const isExtensionOrigin = origin.startsWith('chrome-extension://');
    if (isExtensionOrigin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Sync-Token, X-Account-Email');
      res.setHeader('Vary', 'Origin');
    }

    // Cross-origin Chrome extension requests MUST carry a valid user-bound Sync Pairing Token
    const syncTokenHeader = String(req.headers['x-sync-token'] || '');
    let tokenAccountEmail = '';
    if (isExtensionOrigin || syncTokenHeader) {
      const verified = verifySyncPairingToken(syncTokenHeader);
      if (!verified.valid) {
        res.status(401).json({
          ok: false,
          error: 'Sync Code is missing or expired. Generate a fresh Sync Code in A&I Settings.',
        });
        return;
      }
      tokenAccountEmail = verified.accountEmail || '';
    }

    const allowedKeys: PortalLoginKey[] = ['google', 'linkedin', 'naukri', 'shine', 'apna', 'internshala'];
    const rawKey = typeof req.body?.portalKey === 'string' ? req.body.portalKey.trim().toLowerCase() : '';
    const validKey = allowedKeys.includes(rawKey as PortalLoginKey) ? (rawKey as PortalLoginKey) : undefined;
    const effectiveEmail = tokenAccountEmail || getRequestAccountEmail(req) || undefined;

    try {
      const data = await importPortalSessionCookies({
        cookies: Array.isArray(req.body?.cookies) ? req.body.cookies : undefined,
        cookieHeader: typeof req.body?.cookieHeader === 'string' ? req.body.cookieHeader.slice(0, 64000) : undefined,
        portalKey: validKey,
        origins: Array.isArray(req.body?.origins) ? req.body.origins : undefined,
        accountEmail: effectiveEmail,
        userAgent: typeof req.body?.userAgent === 'string' ? req.body.userAgent.slice(0, 500) : undefined,
      });
      res.json({ ok: true, durationMs: Date.now() - started, data });
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ ok: false, error: mapped.message, code: mapped.code });
    }
  });

  app.post(
    '/api/agent/force-stop',
    wrapStage(async (req) => {
      const rawId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : '';
      const validId = /^[a-f0-9]{16,40}$/i.test(rawId) ? rawId : undefined;
      return forceStopAllAgentSessions(validId);
    })
  );

  app.post(
    '/api/agent/session/start',
    wrapStage(async (req) => {
      const { url, goal, mode, job, profile, tailoredPackage, autoApproveSubmit, handsFreeAutoAdvance } = req.body ?? {};
      const validMode =
        mode === 'custom_task' || mode === 'portal_login' ? mode : 'job_apply';
      return startBrowserAgentSession({
        url: typeof url === 'string' ? url : '',
        goal: typeof goal === 'string' ? goal : undefined,
        mode: validMode,
        job: job && typeof job === 'object' ? job : undefined,
        profile: profile && typeof profile === 'object' ? profile : undefined,
        tailoredPackage: tailoredPackage && typeof tailoredPackage === 'object' ? tailoredPackage : null,
        accountEmail: getRequestAccountEmail(req) || undefined,
        autoApproveSubmit: Boolean(autoApproveSubmit),
        handsFreeAutoAdvance: Boolean(handsFreeAutoAdvance),
      });
    })
  );

  app.get('/api/agent/session/:sessionId', (req, res) => {
    try {
      const id = String(req.params.sessionId || '').trim();
      if (!/^[a-f0-9]{16,40}$/i.test(id)) {
        res.status(400).json({ ok: false, error: 'Invalid session ID.' });
        return;
      }
      res.json({ ok: true, data: getAgentSessionSnapshot(id) });
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ ok: false, error: mapped.message, code: mapped.code });
    }
  });

  app.post(
    '/api/agent/session/:sessionId/interact',
    wrapStage(async (req) => {
      const id = String(req.params.sessionId || '').trim();
      if (!/^[a-f0-9]{16,40}$/i.test(id)) {
        throw mapGeminiError(new Error('Invalid session ID.'));
      }
      const action = req.body?.action;
      if (!action || typeof action !== 'object' || typeof action.type !== 'string') {
        throw mapGeminiError(new Error('Invalid browser interaction action.'));
      }
      return interactWithAgentSession(id, action);
    })
  );

  app.post(
    '/api/agent/session/:sessionId/approve',
    wrapStage(async (req) => {
      const id = String(req.params.sessionId || '').trim();
      if (!/^[a-f0-9]{16,40}$/i.test(id)) {
        throw mapGeminiError(new Error('Invalid session ID.'));
      }
      return approveAgentPendingAction(id);
    })
  );

  app.post(
    '/api/agent/session/:sessionId/resume',
    wrapStage(async (req) => {
      const id = String(req.params.sessionId || '').trim();
      if (!/^[a-f0-9]{16,40}$/i.test(id)) {
        throw mapGeminiError(new Error('Invalid session ID.'));
      }
      const extraInstruction = typeof req.body?.extraInstruction === 'string' ? req.body.extraInstruction : undefined;
      const answers = Array.isArray(req.body?.answers) ? req.body.answers : undefined;
      return resumeAgentSession(id, extraInstruction, answers);
    })
  );

  app.post(
    '/api/agent/session/:sessionId/stop',
    wrapStage(async (req) => {
      const id = String(req.params.sessionId || '').trim();
      if (!/^[a-f0-9]{16,40}$/i.test(id)) {
        throw mapGeminiError(new Error('Invalid session ID.'));
      }
      return stopAgentSession(id);
    })
  );

  app.delete('/api/agent/session/:sessionId', async (req, res) => {
    const id = String(req.params.sessionId || '').trim();
    if (!/^[a-f0-9]{16,40}$/i.test(id)) {
      res.status(400).json({ ok: false, error: 'Invalid session ID.' });
      return;
    }
    const result = await closeAgentSession(id);
    res.json({ ok: true, data: result });
  });

  // Self-Learning Master Agent routes (per-user isolated persistent memory)
  app.get(
    '/api/master-agent/memory',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      return getMasterAgentMemory(accountEmail);
    })
  );

  app.post(
    '/api/master-agent/event',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      const allowedTypes: MasterEventType[] = [
        'portal_applied',
        'email_sent',
        'waf_blocked',
        'signup_wall',
        'qualification_skipped',
        'suspicion_skipped',
        'user_skipped',
        'user_removed',
        'user_dismissed',
        'user_marked_done',
        'auto_removed',
        'failed',
      ];
      const rawType = String(req.body?.eventType || '').trim() as MasterEventType;
      if (!allowedTypes.includes(rawType)) {
        throw mapGeminiError(new Error('Invalid Master Agent eventType.'));
      }
      return recordMasterAgentEvent(accountEmail, {
        eventType: rawType,
        company: typeof req.body?.company === 'string' ? req.body.company : undefined,
        title: typeof req.body?.title === 'string' ? req.body.title : undefined,
        url: typeof req.body?.url === 'string' ? req.body.url : undefined,
        portal: typeof req.body?.portal === 'string' ? req.body.portal : undefined,
        detail: typeof req.body?.detail === 'string' ? req.body.detail : undefined,
      });
    })
  );

  app.post(
    '/api/master-agent/qualification-check',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      const memory = getMasterAgentMemory(accountEmail);
      const result = evaluateCandidateQualification({
        profile: req.body?.profile && typeof req.body.profile === 'object' ? req.body.profile : null,
        jobTitle: typeof req.body?.jobTitle === 'string' ? req.body.jobTitle : undefined,
        jobDescription: typeof req.body?.jobDescription === 'string' ? req.body.jobDescription : undefined,
        requirements: Array.isArray(req.body?.requirements)
          ? req.body.requirements.map((r: unknown) => String(r || ''))
          : undefined,
      });
      if (!memory.settings.enforceQualificationCheck) {
        return {
          ...result,
          qualified: true,
          reason: `Qualification filter off (${result.shortLabel})`,
        };
      }
      return result;
    })
  );

  app.post(
    '/api/master-agent/run-report',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      const body = req.body ?? {};
      const items: MasterRunReportJobItem[] = Array.isArray(body.items)
        ? body.items.slice(0, 80).map((it: Record<string, unknown>) => ({
            jobId: String(it?.jobId || ''),
            company: String(it?.company || 'Company').slice(0, 120),
            title: String(it?.title || 'Role').slice(0, 120),
            portal: String(it?.portal || 'Portal').slice(0, 80),
            outcome: (String(it?.outcome || 'failed') as MasterRunReportJobItem['outcome']),
            qualificationCheck: String(it?.qualificationCheck || 'Checked').slice(0, 160),
            actionsTaken: String(it?.actionsTaken || '').slice(0, 260),
            emailTo: typeof it?.emailTo === 'string' ? it.emailTo.slice(0, 160) : undefined,
          }))
        : [];

      return saveMasterRunReport(accountEmail, {
        startedAt: typeof body.startedAt === 'string' ? body.startedAt : new Date().toISOString(),
        finishedAt: typeof body.finishedAt === 'string' ? body.finishedAt : new Date().toISOString(),
        durationSec: Math.max(0, Number(body.durationSec) || 0),
        totalProcessed: Math.max(0, Number(body.totalProcessed) || items.length),
        portalConfirmedCount: Math.max(0, Number(body.portalConfirmedCount) || 0),
        emailSentCount: Math.max(0, Number(body.emailSentCount) || 0),
        qualificationSkippedCount: Math.max(0, Number(body.qualificationSkippedCount) || 0),
        suspicionSkippedCount: Math.max(0, Number(body.suspicionSkippedCount) || 0),
        autoRemovedCount: Math.max(0, Number(body.autoRemovedCount) || 0),
        skippedCount: Math.max(0, Number(body.skippedCount) || 0),
        failedCount: Math.max(0, Number(body.failedCount) || 0),
        summaryHeadline: String(body.summaryHeadline || 'Run complete').slice(0, 260),
        items,
      });
    })
  );

  app.post(
    '/api/master-agent/decide',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      return evaluateMasterJobDecision(accountEmail, {
        url: typeof req.body?.url === 'string' ? req.body.url : undefined,
        company: typeof req.body?.company === 'string' ? req.body.company : undefined,
        title: typeof req.body?.title === 'string' ? req.body.title : undefined,
        sourcePortal: typeof req.body?.sourcePortal === 'string' ? req.body.sourcePortal : undefined,
        hasContactEmail: Boolean(req.body?.hasContactEmail),
        connectedPortals: Array.isArray(req.body?.connectedPortals)
          ? req.body.connectedPortals.map((v: unknown) => String(v || ''))
          : undefined,
      });
    })
  );

  app.post(
    '/api/master-agent/teach',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      const instruction = typeof req.body?.instruction === 'string' ? req.body.instruction : '';
      return teachMasterAgentRule(accountEmail, instruction);
    })
  );

  app.post(
    '/api/master-agent/settings',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      return updateMasterAgentSettings(accountEmail, {
        autopilotEnabled:
          typeof req.body?.autopilotEnabled === 'boolean' ? req.body.autopilotEnabled : undefined,
        autoBypassSignupWalls:
          typeof req.body?.autoBypassSignupWalls === 'boolean' ? req.body.autoBypassSignupWalls : undefined,
        autoRemoveDeadEnds:
          typeof req.body?.autoRemoveDeadEnds === 'boolean' ? req.body.autoRemoveDeadEnds : undefined,
        enforceQualificationCheck:
          typeof req.body?.enforceQualificationCheck === 'boolean'
            ? req.body.enforceQualificationCheck
            : undefined,
        skipSuspiciousJobs:
          typeof req.body?.skipSuspiciousJobs === 'boolean' ? req.body.skipSuspiciousJobs : undefined,
      });
    })
  );

  app.delete('/api/master-agent/rules/:ruleId', (req, res) => {
    const accountEmail = getRequestAccountEmail(req);
    const ruleId = String(req.params.ruleId || '').trim();
    if (!ruleId || ruleId.length > 80) {
      res.status(400).json({ ok: false, error: 'Invalid rule ID.' });
      return;
    }
    const memory = deleteMasterAgentRule(accountEmail, ruleId);
    res.json({ ok: true, data: memory });
  });

  app.post(
    '/api/master-agent/reset',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      return resetMasterAgentMemory(accountEmail);
    })
  );

  // Persistent Server-Side Application & Backend Logs (per-user isolated + downloadable)
  app.get(
    '/api/logs',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      return getBackendLogs(accountEmail, {
        limit: typeof req.query?.limit === 'string' ? Number(req.query.limit) : undefined,
        level: typeof req.query?.level === 'string' ? req.query.level : undefined,
        category: typeof req.query?.category === 'string' ? req.query.category : undefined,
      });
    })
  );

  app.post(
    '/api/logs',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      const b = req.body ?? {};
      return appendBackendLog(accountEmail, {
        runId: typeof b.runId === 'string' ? b.runId : undefined,
        category: (typeof b.category === 'string' ? b.category : 'system') as BackendLogCategory,
        level: (typeof b.level === 'string' ? b.level : 'info') as BackendLogLevel,
        company: typeof b.company === 'string' ? b.company : 'System',
        title: typeof b.title === 'string' ? b.title : 'Event',
        portal: typeof b.portal === 'string' ? b.portal : 'Portal',
        url: typeof b.url === 'string' ? b.url : undefined,
        portalStatus: (typeof b.portalStatus === 'string' ? b.portalStatus : 'none') as BackendPortalStatus,
        emailStatus: (typeof b.emailStatus === 'string' ? b.emailStatus : 'none') as BackendEmailStatus,
        emailFrom: typeof b.emailFrom === 'string' ? b.emailFrom : undefined,
        emailTo: typeof b.emailTo === 'string' ? b.emailTo : undefined,
        emailMessageId: typeof b.emailMessageId === 'string' ? b.emailMessageId : undefined,
        summary: typeof b.summary === 'string' ? b.summary : '',
        backendDetail: typeof b.backendDetail === 'string' ? b.backendDetail : '',
      });
    })
  );

  app.get('/api/logs/download', (req, res) => {
    try {
      const accountEmail = getRequestAccountEmail(req);
      const rawFmt = typeof req.query?.format === 'string' ? req.query.format.toLowerCase() : 'txt';
      const fmt: 'txt' | 'csv' | 'json' = rawFmt === 'csv' || rawFmt === 'json' ? rawFmt : 'txt';
      const exported = formatBackendLogsForDownload(accountEmail, fmt);
      res.setHeader('Content-Type', exported.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(exported.content);
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ ok: false, error: mapped.message, code: mapped.code });
    }
  });

  app.delete(
    '/api/logs',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      return clearBackendLogs(accountEmail);
    })
  );

  app.get(
    '/api/maps/offices',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      return loadSavedMapsOffices(accountEmail);
    })
  );

  app.delete(
    '/api/maps/offices',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      return clearSavedMapsOffices(accountEmail);
    })
  );

  app.delete(
    '/api/maps/offices/:id',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      const id = decodeURIComponent(String(req.params?.id || ''));
      return deleteSavedMapsOffice(accountEmail, id);
    })
  );

  app.post(
    '/api/maps/offices/outreach',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      const { id, callStatus, isDone } = req.body ?? {};
      if (!id || typeof id !== 'string') {
        throw new Error('Office id is required');
      }
      return updateSavedMapsOfficeOutreach(accountEmail, id, {
        callStatus: typeof callStatus === 'string' ? callStatus : undefined,
        isDone: typeof isDone === 'boolean' ? isDone : undefined,
      });
    })
  );

  app.get('/api/maps/offices/export', (req, res) => {
    try {
      const accountEmail = getRequestAccountEmail(req);
      const csv = formatMapsOfficesCsv(accountEmail);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${csv.filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(csv.content);
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ ok: false, error: mapped.message, code: mapped.code });
    }
  });

  app.get(
    '/api/maps/live-scrape/status',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      return getBackgroundMapsScrapeStatus(accountEmail);
    })
  );

  app.post(
    '/api/maps/live-scrape/start',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      const b = req.body ?? {};
      const roleQuery = typeof b.role === 'string' && b.role.trim() ? b.role.trim() : 'IT BPO Corporate Office';
      const rawZone = typeof b.zone === 'string' ? b.zone : 'all';
      const zoneId: KolkataZoneId =
        rawZone === 'sector_v' || rawZone === 'park_street' || rawZone === 'dalhousie' || rawZone === 'kasba'
          ? rawZone
          : 'all';
      return startBackgroundMapsScrape({ roleQuery, zoneId, accountEmail });
    })
  );

  app.post(
    '/api/maps/live-scrape/stop',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      return stopBackgroundMapsScrape(accountEmail);
    })
  );

  app.post(
    '/api/maps/live-scrape/pause',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      return pauseBackgroundMapsScrape(accountEmail);
    })
  );

  app.post(
    '/api/maps/live-scrape/resume',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      return resumeBackgroundMapsScrape(accountEmail);
    })
  );

  app.post(
    '/api/maps/offices/undo',
    wrapStage(async (req) => {
      const accountEmail = getRequestAccountEmail(req);
      return undoClearMapsOffices(accountEmail);
    })
  );

  app.post(
    '/api/maps/call-prep',
    wrapStage(async (req) => {
      const b = req.body ?? {};
      return generateCallPrepScript({
        candidateName: String(b.candidateName || ''),
        candidateHeadline: String(b.candidateHeadline || ''),
        skills: Array.isArray(b.skills) ? b.skills.map(String) : [],
        company: String(b.company || ''),
        roleTitle: String(b.roleTitle || ''),
        zoneOrAddress: String(b.zoneOrAddress || ''),
      });
    })
  );

  app.get('/api/maps/live-scrape', async (req, res) => {
    const accountEmail = getRequestAccountEmail(req);
    const roleQuery = typeof req.query?.role === 'string' ? req.query.role : 'IT BPO Corporate Office';
    const rawZone = typeof req.query?.zone === 'string' ? req.query.zone : 'all';
    const zoneId: KolkataZoneId =
      rawZone === 'sector_v' || rawZone === 'park_street' || rawZone === 'dalhousie' || rawZone === 'kasba'
        ? rawZone
        : 'all';

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const ctrl = new AbortController();
    req.on('close', () => ctrl.abort());

    const sendEvent = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    try {
      await runLiveKolkataMapsScrape({
        roleQuery,
        zoneId,
        accountEmail,
        signal: ctrl.signal,
        onProgress: (info) => sendEvent('progress', info),
        onRow: (row) => sendEvent('row', row),
      });
    } catch (err) {
      sendEvent('error', { message: err instanceof Error ? err.message : 'Live maps scrape failed.' });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  if (!process.env.VERCEL && process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (!process.env.VERCEL) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

if (!process.env.VERCEL) {
  const PORT = Number(process.env.PORT) || 3000;
  createCadenceApp()
    .then((app) => {
      app.listen(PORT, '0.0.0.0', () => {
        console.log(`Cadence server listening on http://0.0.0.0:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('Failed to start Cadence server:', err);
      process.exit(1);
    });
}
