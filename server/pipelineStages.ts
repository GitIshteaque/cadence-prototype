import { Type, type Schema } from '@google/genai';
import {
  assertSafePublicUrl,
  callFreeLlmChat,
  callOpenRouterChat,
  callWithRetry,
  classifyAndRankCompanyEmails,
  extractContactsFromHtmlOrText,
  fetchPublicPageText,
  generateGeminiWithFallback,
  getFreeLlmConfig,
  getOpenRouterConfig,
  hasGeminiKey,
  isGeminiDisabled,
  isHrEmailAddress,
  PipelineError,
  type ClassifiedEmailType,
} from './geminiClient.ts';
import {
  crawlCompanyWebsiteForContacts,
  deriveCvAlternativeSearchQueries,
  extractCompanyWebsiteFromJobPage,
  extractJsonLdJobPosting,
  isDomainOrLocationMismatch,
  isExcludedLead,
  isIndiaOrWorldwideEligibleRemote,
  isSeniorityMismatch,
  normalizeLeadExcludeKey,
  normalizeUrlExcludeKey,
  resolveCompanyDomainAndCrawl,
  scrapeApnaIndiaJobs,
  scrapeFounditIndiaJobs,
  scrapeInternshalaKolkataJobs,
  scrapeLinkedInIndiaJobs,
  scrapeMultiBoardJobs,
  scrapeNaukriIndiaJobs,
  scrapePhotonKolkataCompanies,
  scrapeShineIndiaJobs,
  type CandidateCareerLevel,
  type ScrapedBoardJob,
} from './jobScraperService.ts';
import { getConnectedPortalSessions, type PortalLoginKey } from './browserAgentService.ts';
import {
  getDiscoveryHistoryExcludeSet,
  recordDiscoveryHistoryBatch,
} from './discoveryLogService.ts';
import type {
  CandidateProfile,
  DiscoveredJobLead,
  FitEvaluation,
  InterviewPrep,
  JobApplication,
  ResearchSource,
  ReviewAudit,
  TailoredPackage,
} from '../src/types/cadence.ts';

function safeJsonParse<T>(raw: string | undefined, fallbackMsg: string): T {
  const text = (raw || '').trim();
  if (!text) {
    throw new PipelineError(fallbackMsg, 502, 'EMPTY_MODEL_RESPONSE');
  }
  const stripped = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(stripped) as T;
  } catch {
    const firstBrace = stripped.indexOf('{');
    const lastBrace = stripped.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(stripped.slice(firstBrace, lastBrace + 1)) as T;
      } catch {
        // fall through
      }
    }
    throw new PipelineError(fallbackMsg, 502, 'INVALID_JSON_RESPONSE');
  }
}

async function runStructuredJsonStage<T>(params: {
  systemInstruction: string;
  prompt: string;
  responseSchema: Schema;
  fallbackMsg: string;
}): Promise<T> {
  return callWithRetry(async () => {
    const schemaInstruction = `${params.systemInstruction}\n\nReturn ONLY a valid JSON object strictly matching this JSON schema:\n${JSON.stringify(params.responseSchema)}`;
    const geminiOff = isGeminiDisabled();

    if (getFreeLlmConfig()) {
      try {
        const text = await callFreeLlmChat({
          systemInstruction: schemaInstruction,
          userPrompt: params.prompt,
          expectJson: true,
        });
        return safeJsonParse<T>(text, params.fallbackMsg);
      } catch (err) {
        if (geminiOff && !getOpenRouterConfig()) {
          throw err;
        }
        if (!getOpenRouterConfig() && !hasGeminiKey()) {
          throw err;
        }
      }
    }

    if (getOpenRouterConfig()) {
      try {
        const text = await callOpenRouterChat({
          systemInstruction: schemaInstruction,
          userPrompt: params.prompt,
          expectJson: true,
        });
        return safeJsonParse<T>(text, params.fallbackMsg);
      } catch (err) {
        if (geminiOff || !hasGeminiKey()) {
          throw err;
        }
      }
    }

    if (geminiOff) {
      throw new PipelineError(
        'Free LLM API is unavailable and Gemini fallback is disabled (DISABLE_GEMINI_FALLBACK=true). Verify your Free LLM API key and endpoint.',
        502,
        'FREE_LLM_REQUIRED'
      );
    }

    const response = await generateGeminiWithFallback({
      contents: params.prompt,
      config: {
        systemInstruction: params.systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: params.responseSchema,
      },
    });
    return safeJsonParse<T>(response.text, params.fallbackMsg);
  });
}

function extractGroundingSources(response: unknown): ResearchSource[] {
  const chunks = (
    response as {
      candidates?: Array<{
        groundingMetadata?: {
          groundingChunks?: Array<{
            web?: { uri?: string; title?: string };
            maps?: { uri?: string; title?: string };
          }>;
        };
      }>;
    }
  )?.candidates?.[0]?.groundingMetadata?.groundingChunks;

  if (!Array.isArray(chunks)) return [];
  const seen = new Set<string>();
  const results: ResearchSource[] = [];
  for (const chunk of chunks) {
    const uri = (chunk?.maps?.uri || chunk?.web?.uri || '').trim();
    const rawTitle = (chunk?.maps?.title || chunk?.web?.title || uri || 'Source').trim();
    const title = chunk?.maps?.uri ? `Google Maps: ${rawTitle}` : rawTitle;
    if (uri && (uri.startsWith('http://') || uri.startsWith('https://')) && !seen.has(uri)) {
      seen.add(uri);
      results.push({ title: title.slice(0, 140), url: uri.slice(0, 1000) });
    }
  }
  return results.slice(0, 12);
}

// ============================================================================
// STAGE 1: /setup — Parse Candidate Profile from Raw Master CV
// ============================================================================
export async function parseProfileFromCv(rawCvText: string) {
  const trimmed = rawCvText.trim();
  if (trimmed.length < 40) {
    throw new PipelineError('Please paste at least a short CV or resume summary to parse.', 400, 'INPUT_TOO_SHORT');
  }

  return runStructuredJsonStage<Record<string, unknown>>({
    systemInstruction:
      'You are a meticulous career data parser. Extract strictly verified facts from the provided resume into clean structured JSON. Preserve concrete numbers and dates verbatim.',
    prompt: `Extract structured candidate profile data faithfully from the CV text below. Do NOT fabricate skills, dates, titles, or metrics that are not present in the source text.\n\nCV TEXT:\n${trimmed.slice(0, 28000)}`,
    fallbackMsg: 'Could not parse CV structure from model output.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        fullName: { type: Type.STRING },
        headline: { type: Type.STRING },
        email: { type: Type.STRING },
        phone: { type: Type.STRING },
        location: { type: Type.STRING },
        portfolioUrl: { type: Type.STRING },
        linkedinUrl: { type: Type.STRING },
        summary: { type: Type.STRING },
        skills: { type: Type.ARRAY, items: { type: Type.STRING } },
        experiences: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              role: { type: Type.STRING },
              company: { type: Type.STRING },
              location: { type: Type.STRING },
              dates: { type: Type.STRING },
              bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['role', 'company', 'location', 'dates', 'bullets'],
          },
        },
        projects: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              roleOrContext: { type: Type.STRING },
              dates: { type: Type.STRING },
              description: { type: Type.STRING },
              technologies: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['name', 'roleOrContext', 'dates', 'description', 'technologies'],
          },
        },
        education: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              degree: { type: Type.STRING },
              institution: { type: Type.STRING },
              dates: { type: Type.STRING },
              details: { type: Type.STRING },
            },
            required: ['degree', 'institution', 'dates', 'details'],
          },
        },
        suggestedTargetRoles: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: [
        'fullName',
        'headline',
        'email',
        'phone',
        'location',
        'portfolioUrl',
        'linkedinUrl',
        'summary',
        'skills',
        'experiences',
        'projects',
        'education',
        'suggestedTargetRoles',
      ],
    },
  });
}

// ============================================================================
// STAGE 2A: /scrape — CV-First Kolkata/India + Google Maps + Eligible Remote Discovery
// ============================================================================
interface CandidateProfileBrief {
  hasCv: boolean;
  careerLevel: CandidateCareerLevel;
  headline: string;
  summary: string;
  skills: string[];
  recentTitles: string[];
  promptBlock: string;
}

function inferCandidateProfileBrief(profile?: Partial<CandidateProfile> | null): CandidateProfileBrief {
  if (!profile) {
    return {
      hasCv: false,
      careerLevel: 'mid',
      headline: '',
      summary: '',
      skills: [],
      recentTitles: [],
      promptBlock: '',
    };
  }

  const headline = String(profile.headline || '').trim();
  const summary = String(profile.summary || '').trim().slice(0, 600);
  const skills = Array.isArray(profile.skills)
    ? profile.skills.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 20)
    : [];
  const experiences = Array.isArray(profile.experiences) ? profile.experiences : [];
  const recentTitles = experiences
    .map((e) => String(e?.role || '').trim())
    .filter(Boolean)
    .slice(0, 6);
  const rawCvSnippet = String(profile.rawCvText || '').trim().slice(0, 1500);

  const combinedTitles = [headline, ...recentTitles].join(' ').toLowerCase();
  const hasCv = Boolean(headline || skills.length > 0 || experiences.length > 0 || rawCvSnippet.length > 40);

  const explicitLevel = profile?.hardGates?.experienceLevel;
  const hasFresherOrEntrySignals =
    experiences.length === 0 ||
    /\b(intern|fresher|junior|jr\.?|trainee|graduate|associate|entry|student|campus|apprentice|executive|representative|agent|support|telecaller|coordinator|bpo)\b/i.test(
      combinedTitles
    );

  let careerLevel: CandidateCareerLevel = 'entry';
  if (explicitLevel === 'fresher' || explicitLevel === 'entry') {
    careerLevel = 'entry';
  } else if (explicitLevel === 'mid') {
    careerLevel = 'mid';
  } else if (explicitLevel === 'senior') {
    careerLevel = 'senior';
  } else if (
    experiences.length >= 2 &&
    !hasFresherOrEntrySignals &&
    /\b(vp|director|head of|principal|chief|cto|ceo|founder|staff)\b/i.test(combinedTitles)
  ) {
    careerLevel = 'lead';
  } else if (
    experiences.length >= 2 &&
    !hasFresherOrEntrySignals &&
    /\b(senior|sr\.?|team\s*lead(?:er)?|supervisor|architect|manager)\b/i.test(combinedTitles)
  ) {
    careerLevel = 'senior';
  } else if (experiences.length >= 3 && !hasFresherOrEntrySignals) {
    careerLevel = 'mid';
  } else {
    careerLevel = 'entry';
  }

  const levelLabel =
    careerLevel === 'entry'
      ? 'Entry-Level / Executive / Associate (STRICTLY DO NOT suggest Team Leader, TL, Supervisor, Manager, Assistant Manager, Senior, Director, VP, or 3+ yrs roles)'
      : careerLevel === 'mid'
        ? 'Mid-Level Individual Contributor (STRICTLY DO NOT suggest Team Leader, TL, Supervisor, Manager, Director, VP, Head of, or Executive roles)'
        : careerLevel === 'senior'
          ? 'Senior Individual Contributor / Specialist (DO NOT suggest VP/C-suite roles)'
          : 'Lead / Principal';

  const promptBlock = hasCv
    ? [
        `CANDIDATE CV PROFILE (PRIMARY MATCH KEY):`,
        `- Headline: ${headline || 'Not specified'}`,
        `- Inferred Career Level: ${levelLabel}`,
        recentTitles.length ? `- Past Roles: ${recentTitles.join(' | ')}` : '',
        skills.length ? `- Verified Skills: ${skills.join(', ')}` : '',
        summary ? `- Summary: ${summary}` : '',
        !summary && rawCvSnippet ? `- CV Excerpt: ${rawCvSnippet.slice(0, 700)}` : '',
      ]
        .filter(Boolean)
        .join('\n')
    : '';

  return {
    hasCv,
    careerLevel,
    headline,
    summary,
    skills,
    recentTitles,
    promptBlock,
  };
}

function tokenizeQuery(input: string): string[] {
  const stopWords = new Set([
    'and',
    'the',
    'for',
    'with',
    'from',
    'into',
    'remote',
    'hybrid',
    'onsite',
    'any',
    'job',
    'jobs',
    'role',
    'roles',
    'position',
    'india',
    'west',
    'bengal',
  ]);
  return input
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !stopWords.has(t));
}

function isKolkataOrWestBengal(text: string): boolean {
  return /\b(kolkata|calcutta|west bengal|salt lake|sector v|new town|rajarhat|howrah|durgapur|siliguri)\b/i.test(
    text || ''
  );
}

function isIndiaLocation(text: string): boolean {
  return /\b(india|kolkata|calcutta|west bengal|bengaluru|bangalore|mumbai|delhi|ncr|noida|gurgaon|gurugram|hyderabad|pune|chennai)\b/i.test(
    text || ''
  );
}

function scoreBoardJob(
  job: ScrapedBoardJob,
  roleTokens: string[],
  keywordTokens: string[],
  cvSkillTokens: string[],
  locationTokens: string[],
  workMode: string
): number {
  const titleLower = job.title.toLowerCase();
  const tagsLower = job.tags.join(' ').toLowerCase();
  const bodyLower = job.plainText.slice(0, 3500).toLowerCase();
  const locLower = job.location.toLowerCase();

  let score = 0;
  let roleHit = 0;
  let cvSkillHits = 0;

  for (const tok of roleTokens) {
    if (titleLower.includes(tok)) {
      score += 12;
      roleHit += 1;
    } else if (tagsLower.includes(tok)) {
      score += 6;
      roleHit += 1;
    } else if (bodyLower.includes(tok)) {
      score += 2;
    }
  }

  for (const tok of keywordTokens) {
    if (titleLower.includes(tok)) score += 7;
    else if (tagsLower.includes(tok)) score += 5;
    else if (bodyLower.includes(tok)) score += 2;
  }

  // Primary CV skill overlap boost
  for (const skill of cvSkillTokens) {
    if (titleLower.includes(skill)) {
      score += 6;
      cvSkillHits += 1;
    } else if (tagsLower.includes(skill) || bodyLower.includes(skill)) {
      score += 3;
      cvSkillHits += 1;
    }
  }

  // If user has a CV and neither role nor CV skills overlap meaningfully, discard
  if (cvSkillTokens.length > 0 && roleHit === 0 && cvSkillHits === 0) {
    return 0;
  }

  if (isKolkataOrWestBengal(job.location)) score += 25;
  else if (isIndiaLocation(job.location)) score += 14;
  else if (locLower.includes('worldwide') || locLower.includes('anywhere') || locLower.includes('global')) {
    score += 6;
  }

  for (const tok of locationTokens) {
    if (locLower.includes(tok)) score += 4;
  }

  if (workMode && workMode !== 'Any' && job.workMode.toLowerCase() === workMode.toLowerCase()) {
    score += 3;
  }

  // Bonus if company email is already extracted
  if (job.contactEmail) score += 8;

  return score;
}

function buildDirectSummary(plainText: string): string {
  const cleaned = plainText.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= 420) return cleaned;
  const cut = cleaned.slice(0, 420);
  const lastPeriod = cut.lastIndexOf('.');
  return lastPeriod > 180 ? cut.slice(0, lastPeriod + 1) : `${cut}...`;
}

// ============================================================================
// GOOGLE MAPS + OPENSTREETMAP KOLKATA LOCAL COMPANY SCRAPER
// ============================================================================
async function discoverGoogleMapsCompanies(params: {
  roleQuery: string;
  location: string;
  keywords: string;
  candidateBrief: CandidateProfileBrief;
  page?: number;
  excludeSet?: Set<string>;
}): Promise<{ leads: DiscoveredJobLead[]; sources: ResearchSource[] }> {
  const targetLocation = params.location.trim() || 'Kolkata, West Bengal, India';
  const useKolkataCoords = isKolkataOrWestBengal(targetLocation) || !params.location.trim();

  // Always run zero-quota Kolkata Map Office Scraper in parallel with Gemini Google Maps (gemini-2.5-flash)
  const photonPromise = scrapePhotonKolkataCompanies({
    roleQuery: params.roleQuery,
    location: targetLocation,
    keywords: params.keywords,
    cvSkills: params.candidateBrief.skills,
    page: params.page,
    excludeSet: params.excludeSet,
  }).catch(() => ({ leads: [] as DiscoveredJobLead[], sources: [] as ResearchSource[] }));

  const geminiMapsPromise = (async (): Promise<{ leads: DiscoveredJobLead[]; sources: ResearchSource[] }> => {
    if (!hasGeminiKey()) {
      return { leads: [], sources: [] };
    }
    try {
      const mapsPrompt = [
        `Find 6 real, active companies, offices, agencies, or employers in ${targetLocation} (focusing on business hubs like Salt Lake Sector V, New Town, Park Street, Rajarhat if in Kolkata) that hire for "${params.roleQuery}" roles matching this candidate's background:`,
        params.candidateBrief.promptBlock || `Skills / Keywords: ${params.keywords || params.roleQuery}`,
        '',
        'For EACH real company found on Google Maps, list:',
        '1. Exact Company Name',
        '2. Exact Office Address / Area in the city',
        '3. Official Phone Number (from Google Maps listing if available)',
        '4. Official Website URL (if available)',
        '5. The best CV-appropriate role title to apply for (matching their exact seniority level, NOT over-senior manager/VP titles)',
        '6. Brief 2-sentence explanation of what the company does and why it fits the candidate CV.',
      ].join('\n');

      // Google Maps grounding requires the gemini-2.5 series
      const mapsResponse = await generateGeminiWithFallback(
        {
          contents: mapsPrompt,
          config: {
            tools: [{ googleMaps: {} }],
            ...(useKolkataCoords
              ? {
                  toolConfig: {
                    retrievalConfig: {
                      latLng: {
                        latitude: 22.5726,
                        longitude: 88.3639,
                      },
                    },
                  },
                }
              : {}),
          },
        },
        ['gemini-2.5-flash']
      );

      const mapsText = (mapsResponse.text || '').trim();
      const mapsSources = extractGroundingSources(mapsResponse);
      if (!mapsText || mapsText.length < 40) {
        return { leads: [], sources: mapsSources };
      }

      const structured = await runStructuredJsonStage<{
        companies?: Array<{
          company: string;
          suggestedRole: string;
          location: string;
          phone: string;
          websiteUrl: string;
          summary: string;
          skillsMatched: string[];
        }>;
      }>({
        systemInstruction:
          'Extract ONLY the real companies explicitly mentioned in the Google Maps research text below. Never invent company names, phone numbers, or websites.',
        prompt: `Convert the Google Maps company list into clean JSON.\n\nGOOGLE MAPS RESEARCH:\n${mapsText.slice(0, 12000)}`,
        fallbackMsg: 'Could not structure Google Maps companies.',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            companies: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  company: { type: Type.STRING },
                  suggestedRole: { type: Type.STRING },
                  location: { type: Type.STRING },
                  phone: { type: Type.STRING },
                  websiteUrl: { type: Type.STRING },
                  summary: { type: Type.STRING },
                  skillsMatched: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['company', 'suggestedRole', 'location', 'phone', 'websiteUrl', 'summary', 'skillsMatched'],
              },
            },
          },
          required: ['companies'],
        },
      });

      const rawCompanies = (structured.companies || [])
        .filter((c) => c.company && c.company.trim().length > 1)
        .slice(0, 6);

      const enrichedLeads = await Promise.all(
        rawCompanies.map(async (c, idx) => {
          const cleanWebsite =
            c.websiteUrl && (c.websiteUrl.startsWith('http://') || c.websiteUrl.startsWith('https://'))
              ? c.websiteUrl.trim()
              : '';

          const parsedDirect = extractContactsFromHtmlOrText({ text: `${c.phone || ''} ${c.summary || ''}` });
          let contactEmail = parsedDirect.emails[0] || '';
          let contactPhone = parsedDirect.phones[0] || '';

          if (cleanWebsite) {
            try {
              const crawled = await crawlCompanyWebsiteForContacts(cleanWebsite, 4500);
              if (!contactEmail && crawled.emails[0]) contactEmail = crawled.emails[0];
              if (!contactPhone && crawled.phones[0]) contactPhone = crawled.phones[0];
            } catch {
              // ignore unreachable website
            }
          } else {
            try {
              const resolved = await resolveCompanyDomainAndCrawl(c.company, 3200);
              if (!contactEmail && resolved.emails[0]) contactEmail = resolved.emails[0];
              if (!contactPhone && resolved.phones[0]) contactPhone = resolved.phones[0];
            } catch {
              // ignore
            }
          }

          const matchedMapSource = mapsSources.find((src) =>
            src.title.toLowerCase().includes(c.company.toLowerCase().split(' ')[0] || '')
          );
          const fallbackMapSearch = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
            `${c.company}, ${c.location || targetLocation}`
          )}`;
          const mapUrl = matchedMapSource?.url || mapsSources[idx]?.url || fallbackMapSearch;

          let hostDomain = '';
          if (cleanWebsite) {
            try {
              hostDomain = new URL(cleanWebsite).hostname.replace(/^www\./, '');
            } catch {
              hostDomain = '';
            }
          }

          const hostingInfo = hostDomain
            ? `Official Website (${hostDomain}) · Google Maps Verified`
            : 'Google Maps Local Business Listing';
          const applyInstructions = contactEmail
            ? `Direct HR Email (${contactEmail}) found. Send Tailored CV via email, apply on ${hostDomain || 'company Careers page'}, or call/visit ${c.location || targetLocation}.`
            : hostDomain
              ? `Hosted on ${hostDomain}. Visit Official Website Careers page to apply, or call ${contactPhone || 'office number'} / visit via Google Maps.`
              : `No automated portal form. Open Google Maps listing for phone & directions, or use Flag for Manual Check.`;

          return {
            title: String(c.suggestedRole || params.roleQuery).slice(0, 240),
            company: String(c.company).slice(0, 180),
            location: String(c.location || targetLocation).slice(0, 180),
            workMode: 'Onsite' as const,
            compensation: 'Direct Company Outreach (Google Maps)',
            summary: String(c.summary || `Local employer in ${targetLocation} discovered via Google Maps.`).slice(0, 2500),
            sourceUrl: (cleanWebsite || mapUrl).slice(0, 1000),
            requirements: [
              'Google Maps Local Employer',
              ...(Array.isArray(c.skillsMatched) ? c.skillsMatched.slice(0, 5) : []),
            ].map((r) => String(r).slice(0, 200)),
            contactEmail: contactEmail.slice(0, 254),
            contactPhone: contactPhone.slice(0, 64),
            contactName: '',
            sourcePortal: 'Google Maps',
            postedAt: 'Google Maps',
            mapUrl,
            hostingInfo,
            applyInstructions,
          } satisfies DiscoveredJobLead;
        })
      );

      return { leads: enrichedLeads, sources: mapsSources };
    } catch {
      return { leads: [], sources: [] };
    }
  })();

  const [geminiRes, photonRes] = await Promise.all([geminiMapsPromise, photonPromise]);

  const photonByName = new Map<string, DiscoveredJobLead>();
  for (const pl of photonRes.leads) {
    photonByName.set(pl.company.toLowerCase().trim(), pl);
  }

  const seenCompanies = new Set<string>();
  const mergedLeads: DiscoveredJobLead[] = [];
  for (const lead of [...geminiRes.leads, ...photonRes.leads]) {
    const key = lead.company.toLowerCase().trim();
    if (seenCompanies.has(key)) continue;
    seenCompanies.add(key);
    const matchingPhoton = photonByName.get(key);
    if (matchingPhoton && typeof lead.lat !== 'number' && typeof matchingPhoton.lat === 'number') {
      mergedLeads.push({
        ...lead,
        lat: matchingPhoton.lat,
        lng: matchingPhoton.lng,
      });
    } else {
      mergedLeads.push(lead);
    }
  }

  return {
    leads: mergedLeads.slice(0, 10),
    sources: [...geminiRes.sources, ...photonRes.sources],
  };
}

// ============================================================================
// KOLKATA / WEST BENGAL / INDIA LIVE CV-MATCHED JOB SEARCH (CONNECTED PORTALS ONLY)
// ============================================================================
const MANAGED_JOB_PORTAL_KEYS: PortalLoginKey[] = ['linkedin', 'naukri', 'apna', 'shine', 'internshala'];

function detectManagedPortalKey(lead: { sourcePortal?: string; sourceUrl?: string }): PortalLoginKey | null {
  const hay = `${lead.sourcePortal || ''} ${lead.sourceUrl || ''}`.toLowerCase();
  if (hay.includes('linkedin')) return 'linkedin';
  if (hay.includes('naukri')) return 'naukri';
  if (hay.includes('apna.co') || /\bapna\b/.test(hay)) return 'apna';
  if (hay.includes('shine.com') || /\bshine\b/.test(hay)) return 'shine';
  if (hay.includes('internshala')) return 'internshala';
  return null;
}

async function discoverKolkataAndIndiaJobs(params: {
  roleQuery: string;
  alternativeQueries: string[];
  location: string;
  workMode: string;
  keywords: string;
  candidateBrief: CandidateProfileBrief;
  page?: number;
  excludeSet?: Set<string>;
  allowedJobPortals: Set<PortalLoginKey>;
  accountEmail?: string;
}): Promise<{ leads: DiscoveredJobLead[]; sources: ResearchSource[] }> {
  const targetLocation = params.location.trim() || 'Kolkata, West Bengal, India';
  const page = Math.max(1, Math.min(10, Number(params.page) || 1));
  const emptyRes = { leads: [] as DiscoveredJobLead[], sources: [] as ResearchSource[] };

  // STRICTLY scrape ONLY managed portals the user has connected (never scrape disconnected Shine, Internshala, etc.)
  const linkedInPromise = params.allowedJobPortals.has('linkedin')
    ? scrapeLinkedInIndiaJobs({
        roleQuery: params.roleQuery,
        alternativeQueries: params.alternativeQueries,
        location: targetLocation,
        keywords: params.keywords,
        cvSkills: params.candidateBrief.skills,
        careerLevel: params.candidateBrief.careerLevel,
        page,
        excludeSet: params.excludeSet,
      }).catch(() => emptyRes)
    : Promise.resolve(emptyRes);

  // Foundit.in fallback only when no managed portals are connected
  const founditPromise =
    params.allowedJobPortals.size === 0
      ? scrapeFounditIndiaJobs({
          roleQuery: params.roleQuery,
          alternativeQueries: params.alternativeQueries,
          location: targetLocation,
          keywords: params.keywords,
          cvSkills: params.candidateBrief.skills,
          careerLevel: params.candidateBrief.careerLevel,
          page,
          excludeSet: params.excludeSet,
        }).catch(() => emptyRes)
      : Promise.resolve(emptyRes);

  const naukriPromise = params.allowedJobPortals.has('naukri')
    ? scrapeNaukriIndiaJobs({
        roleQuery: params.roleQuery,
        location: targetLocation,
        keywords: params.keywords,
        cvSkills: params.candidateBrief.skills,
        careerLevel: params.candidateBrief.careerLevel,
        page,
        excludeSet: params.excludeSet,
        accountEmail: params.accountEmail,
      }).catch(() => emptyRes)
    : Promise.resolve(emptyRes);

  const shinePromise = params.allowedJobPortals.has('shine')
    ? scrapeShineIndiaJobs({
        roleQuery: params.roleQuery,
        alternativeQueries: params.alternativeQueries,
        location: targetLocation,
        keywords: params.keywords,
        cvSkills: params.candidateBrief.skills,
        careerLevel: params.candidateBrief.careerLevel,
        page,
        excludeSet: params.excludeSet,
      }).catch(() => emptyRes)
    : Promise.resolve(emptyRes);

  const apnaPromise = params.allowedJobPortals.has('apna')
    ? scrapeApnaIndiaJobs({
        roleQuery: params.roleQuery,
        alternativeQueries: params.alternativeQueries,
        location: targetLocation,
        keywords: params.keywords,
        cvSkills: params.candidateBrief.skills,
        careerLevel: params.candidateBrief.careerLevel,
        page,
        excludeSet: params.excludeSet,
      }).catch(() => emptyRes)
    : Promise.resolve(emptyRes);

  const directKolkataPromise = params.allowedJobPortals.has('internshala')
    ? scrapeInternshalaKolkataJobs({
        roleQuery: params.roleQuery,
        alternativeQueries: params.alternativeQueries,
        location: targetLocation,
        keywords: params.keywords,
        cvSkills: params.candidateBrief.skills,
        careerLevel: params.candidateBrief.careerLevel,
        includeIndiaWfh: params.workMode !== 'Onsite',
        page,
        excludeSet: params.excludeSet,
      }).catch(() => emptyRes)
    : Promise.resolve(emptyRes);

  const allowedPortalNames = Array.from(params.allowedJobPortals);
  const blockedPortalNames = MANAGED_JOB_PORTAL_KEYS.filter((k) => !params.allowedJobPortals.has(k));

  // Also run Gemini Google Search grounding targeting direct company career pages + ONLY connected portals
  const geminiSearchPromise = (async (): Promise<{ leads: DiscoveredJobLead[]; sources: ResearchSource[] }> => {
    if (!hasGeminiKey()) {
      return { leads: [], sources: [] };
    }
    try {
      const searchPrompt = [
        `Find 6 REAL, currently open job listings or actively hiring companies in ${targetLocation} (prioritizing Kolkata, West Bengal first, then India remote/hybrid) that genuinely match this candidate's CV:`,
        `- Primary Target Role: ${params.roleQuery}`,
        params.alternativeQueries.length > 0
          ? `- Relevant Alternative Roles (from CV skills): ${params.alternativeQueries.slice(0, 4).join(', ')}`
          : '',
        params.workMode && params.workMode !== 'Any' ? `- Preferred Work Mode: ${params.workMode}` : '',
        params.keywords ? `- Keywords / Skills: ${params.keywords}` : '',
        allowedPortalNames.length > 0
          ? `- Allowed Job Portals (connected by user): ${allowedPortalNames.join(', ')} + Foundit.in + direct company career websites.`
          : `- Focus on Foundit.in and direct company career websites in ${targetLocation}.`,
        blockedPortalNames.length > 0
          ? `- STRICTLY EXCLUDE listings from disconnected portals: ${blockedPortalNames.join(', ')}. Do NOT include URLs from those sites.`
          : '',
        params.candidateBrief.promptBlock,
        '',
        'CRITICAL RULES:',
        '1. STRICT CV FIT: Match the candidate career level accurately. Do NOT return over-senior titles (like Senior Manager, Director, VP, Staff, Principal) if their CV is junior/mid-level.',
        '2. LOCATION PRIORITY: Focus primarily on Kolkata, West Bengal, India (Salt Lake Sector V, New Town, Park Street, etc.) or India-eligible remote roles. NEVER include country-restricted roles outside India (no Germany-only, US-only, UK-only, or EU-only roles).',
        '3. CONTACT EXTRACTION (PRIMARY TARGET): For every company, include their official company website URL AND any verified public hiring/HR/careers email address and office phone number. Never fabricate an email or phone—leave empty string "" if not publicly listed.',
        'Return ONLY a raw JSON object: { "leads": [ { "title": string, "company": string, "location": string, "workMode": "Remote"|"Hybrid"|"Onsite"|"Unspecified", "compensation": string, "summary": string, "sourceUrl": string, "companyWebsite": string, "requirements": string[], "contactEmail": string, "contactPhone": string, "contactName": string } ] }',
      ]
        .filter(Boolean)
        .join('\n');

      const response = await generateGeminiWithFallback({
        contents: searchPrompt,
        config: { tools: [{ googleSearch: {} }] },
      });

      const groundingSources = extractGroundingSources(response);
      const parsed = safeJsonParse<{
        leads?: Array<DiscoveredJobLead & { companyWebsite?: string }>;
      }>(response.text, 'India search returned unreadable format.');

      if (!Array.isArray(parsed.leads) || parsed.leads.length === 0) {
        return { leads: [], sources: groundingSources };
      }

      const filteredRaw = parsed.leads
        .filter((item) => {
          if (!item?.title || !item?.company) return false;
          if (isSeniorityMismatch(item.title, params.candidateBrief.careerLevel, item.summary)) return false;
          return true;
        })
        .slice(0, 6);

      const enriched = await Promise.all(
        filteredRaw.map(async (item, idx) => {
          const checked = extractContactsFromHtmlOrText({
            text: `${item.contactEmail || ''} ${item.contactPhone || ''} ${item.summary || ''}`,
          });
          let contactEmail = checked.emails[0] || '';
          let contactPhone = checked.phones[0] || '';

          const candidateSite =
            (item.companyWebsite && item.companyWebsite.startsWith('http') ? item.companyWebsite : '') ||
            (item.sourceUrl && isCompanyOwnDomain(item.sourceUrl) ? item.sourceUrl : '');

          if (candidateSite && (!contactEmail || !contactPhone)) {
            try {
              const crawled = await crawlCompanyWebsiteForContacts(candidateSite, 4500);
              if (!contactEmail && crawled.emails[0]) contactEmail = crawled.emails[0];
              if (!contactPhone && crawled.phones[0]) contactPhone = crawled.phones[0];
            } catch {
              // ignore
            }
          }

          return {
            title: String(item.title || params.roleQuery).slice(0, 240),
            company: String(item.company || 'Unknown Company').slice(0, 180),
            location: String(item.location || targetLocation).slice(0, 180),
            workMode: (['Remote', 'Hybrid', 'Onsite', 'Unspecified'].includes(item.workMode)
              ? item.workMode
              : 'Unspecified') as DiscoveredJobLead['workMode'],
            compensation: String(item.compensation || 'Not disclosed').slice(0, 160),
            summary: String(item.summary || '').slice(0, 2500),
            sourceUrl: String(item.sourceUrl || item.companyWebsite || groundingSources[idx]?.url || '').slice(0, 1000),
            requirements: Array.isArray(item.requirements)
              ? item.requirements.slice(0, 10).map((r) => String(r).slice(0, 300))
              : [],
            contactEmail: contactEmail.slice(0, 254),
            contactPhone: contactPhone.slice(0, 64),
            contactName: String(item.contactName || '').trim().slice(0, 120),
          } satisfies DiscoveredJobLead;
        })
      );

      return { leads: enriched, sources: groundingSources };
    } catch {
      return { leads: [], sources: [] };
    }
  })();

  const [linkedInRes, founditRes, naukriRes, shineRes, apnaRes, directRes, geminiRes] = await Promise.all([
    linkedInPromise,
    founditPromise,
    naukriPromise,
    shinePromise,
    apnaPromise,
    directKolkataPromise,
    geminiSearchPromise,
  ]);

  // Interleave across connected Indian portals + Foundit so LinkedIn, Foundit, Naukri, Apna, Internshala, Shine & Web all appear!
  const buckets: DiscoveredJobLead[][] = [
    linkedInRes.leads,
    founditRes.leads,
    naukriRes.leads,
    apnaRes.leads,
    shineRes.leads,
    directRes.leads,
    geminiRes.leads.map((l) => ({
      ...l,
      sourcePortal:
        l.sourcePortal ||
        (/naukri\.com/i.test(l.sourceUrl)
          ? 'Naukri'
          : /linkedin\.com/i.test(l.sourceUrl)
            ? 'LinkedIn'
            : /foundit\.in/i.test(l.sourceUrl)
              ? 'Foundit'
              : 'India Web'),
    })),
  ];

  const seen = new Set<string>();
  const merged: DiscoveredJobLead[] = [];
  const maxLen = Math.max(...buckets.map((b) => b.length), 0);
  for (let i = 0; i < maxLen; i++) {
    for (const bucket of buckets) {
      const lead = bucket[i];
      if (!lead) continue;
      // Enforce strict connected-portal filter even for web-grounded results
      const managedPortal = detectManagedPortalKey(lead);
      if (managedPortal && !params.allowedJobPortals.has(managedPortal)) continue;
      if (isExcludedLead(params.excludeSet, lead.company, lead.title, lead.sourceUrl)) continue;
      const key = normalizeLeadExcludeKey(lead.company, lead.title);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(lead);
    }
  }

  return {
    leads: merged.slice(0, 30),
    sources: [
      ...linkedInRes.sources,
      ...founditRes.sources,
      ...naukriRes.sources,
      ...apnaRes.sources,
      ...shineRes.sources,
      ...directRes.sources,
      ...geminiRes.sources,
    ],
  };
}

export async function discoverJobs(params: {
  roleQuery: string;
  location: string;
  workMode: string;
  keywords: string;
  portalUrls?: string[];
  profile?: Partial<CandidateProfile> | null;
  sourceMode?: 'all' | 'kolkata_only' | 'google_maps';
  includeRemoteInternational?: boolean;
  page?: number;
  excludeKeys?: string[];
  freshOnly?: boolean;
  allowedPortals?: PortalLoginKey[];
  strictConnectedOnly?: boolean;
  accountEmail?: string;
}): Promise<{
  leads: DiscoveredJobLead[];
  sources: ResearchSource[];
  pageUsed: number;
  excludedCount: number;
  historyExcludedCount: number;
  portalBreakdown: Record<string, number>;
  connectedPortalsUsed: PortalLoginKey[];
  skippedDisconnectedPortals: PortalLoginKey[];
  searchedAlternativeRoles: string[];
}> {
  const candidateBrief = inferCandidateProfileBrief(params.profile);
  const effectiveAccountEmail = (params.accountEmail || params.profile?.email || '').trim();
  const rawRoleInput =
    (params.roleQuery || '').trim() ||
    params.profile?.hardGates?.targetRoles?.[0] ||
    candidateBrief.headline ||
    candidateBrief.recentTitles[0] ||
    '';

  if (!rawRoleInput && candidateBrief.skills.length === 0 && !(params.keywords || '').trim()) {
    throw new PipelineError(
      'Enter a target role title or complete your Candidate Profile CV so we can match roles automatically.',
      400,
      'QUERY_REQUIRED'
    );
  }

  const cvSearchPlan = deriveCvAlternativeSearchQueries({
    roleQuery: rawRoleInput,
    keywords: params.keywords || '',
    cvSkills: candidateBrief.skills,
    targetRoles: params.profile?.hardGates?.targetRoles || [],
    recentTitles: candidateBrief.recentTitles,
    careerLevel: candidateBrief.careerLevel,
  });
  const effectiveRoleQuery = cvSearchPlan.primaryQuery;
  const alternativeQueries = cvSearchPlan.alternatives;

  const effectiveLocation = (params.location || '').trim() || 'Kolkata, West Bengal, India';
  const sourceMode = params.sourceMode || 'all';
  const pageUsed = Math.max(1, Math.min(10, Number(params.page) || 1));
  const includeRemoteInternational =
    sourceMode === 'all' && params.includeRemoteInternational !== false;

  // Build normalized exclusion set: persistent per-user backend history log + client excludeKeys
  const excludeSet = new Set<string>();
  let historyExcludedCount = 0;
  if (params.freshOnly !== false) {
    const persistentHistory = getDiscoveryHistoryExcludeSet(effectiveAccountEmail);
    historyExcludedCount = persistentHistory.size;
    for (const k of persistentHistory) {
      excludeSet.add(k);
    }
    if (Array.isArray(params.excludeKeys)) {
      for (const raw of params.excludeKeys.slice(0, 600)) {
        const cleaned = String(raw || '').trim().toLowerCase();
        if (!cleaned) continue;
        if (cleaned.startsWith('http://') || cleaned.startsWith('https://')) {
          const uKey = normalizeUrlExcludeKey(cleaned);
          if (uKey) excludeSet.add(uKey);
        } else if (cleaned.includes('::')) {
          const [compPart, ...roleParts] = cleaned.split('::');
          const canon = normalizeLeadExcludeKey(compPart || '', roleParts.join('::'));
          if (canon) excludeSet.add(canon);
          excludeSet.add(cleaned.replace(/\s+/g, ' '));
        } else {
          excludeSet.add(cleaned.replace(/\s+/g, ' '));
        }
      }
    }
  }

  const roleTokens = tokenizeQuery([effectiveRoleQuery, ...alternativeQueries.slice(0, 3)].join(' '));
  const keywordTokens = tokenizeQuery(params.keywords || '');
  const cvSkillTokens = tokenizeQuery(
    [...candidateBrief.skills.slice(0, 12), ...candidateBrief.recentTitles.slice(0, 3)].join(' ')
  );
  const locationTokens = tokenizeQuery(effectiveLocation);

  const primarySearchTerm = tokenizeQuery(effectiveRoleQuery).slice(0, 3).join(' ') || effectiveRoleQuery;
  const customPortalUrls = Array.isArray(params.portalUrls)
    ? params.portalUrls
        .map((u) => String(u || '').trim())
        .filter((u) => u.startsWith('http://') || u.startsWith('https://'))
        .slice(0, 6)
    : [];

  // Resolve connected job portals strictly for THIS active user's isolated browser profile
  let liveConnectedSet = new Set<PortalLoginKey>();
  try {
    const portalStatuses = await getConnectedPortalSessions(effectiveAccountEmail);
    for (const p of portalStatuses) {
      if (p.connected && MANAGED_JOB_PORTAL_KEYS.includes(p.key)) {
        liveConnectedSet.add(p.key);
      }
    }
  } catch {
    // fallback to empty connected set if browser context check fails
  }

  const strictConnected = params.strictConnectedOnly !== false;
  const allowedJobPortals = new Set<PortalLoginKey>();
  if (Array.isArray(params.allowedPortals) && params.allowedPortals.length > 0) {
    for (const key of params.allowedPortals) {
      if (MANAGED_JOB_PORTAL_KEYS.includes(key)) {
        if (!strictConnected || liveConnectedSet.has(key)) {
          allowedJobPortals.add(key);
        }
      }
    }
  } else if (strictConnected) {
    // Always honor live server-side connected sessions even if client passed empty/stale allowedPortals right after Chrome Sync
    for (const key of liveConnectedSet) {
      allowedJobPortals.add(key);
    }
  } else {
    for (const key of MANAGED_JOB_PORTAL_KEYS) {
      allowedJobPortals.add(key);
    }
  }

  const connectedPortalsUsed = MANAGED_JOB_PORTAL_KEYS.filter((k) => allowedJobPortals.has(k));
  const skippedDisconnectedPortals = MANAGED_JOB_PORTAL_KEYS.filter((k) => !allowedJobPortals.has(k));

  // Run Kolkata Google Maps scraper, Connected India Recruiter Portals + Foundit, and Remote Direct Feeds in parallel
  const [mapsResult, kolkataSearchResult, remoteBoardsResult] = await Promise.all([
    sourceMode === 'google_maps' || sourceMode === 'all' || sourceMode === 'kolkata_only'
      ? discoverGoogleMapsCompanies({
          roleQuery: effectiveRoleQuery,
          location: effectiveLocation,
          keywords: params.keywords || '',
          candidateBrief,
          page: pageUsed,
          excludeSet,
        })
      : Promise.resolve({ leads: [] as DiscoveredJobLead[], sources: [] as ResearchSource[] }),
    sourceMode === 'google_maps'
      ? Promise.resolve({ leads: [] as DiscoveredJobLead[], sources: [] as ResearchSource[] })
      : discoverKolkataAndIndiaJobs({
          roleQuery: effectiveRoleQuery,
          alternativeQueries,
          location: effectiveLocation,
          workMode: params.workMode || 'Any',
          keywords: params.keywords || '',
          candidateBrief,
          page: pageUsed,
          excludeSet,
          allowedJobPortals,
          accountEmail: effectiveAccountEmail,
        }),
    sourceMode === 'all'
      ? scrapeMultiBoardJobs({
          primarySearchTerm,
          roleQuery: effectiveRoleQuery,
          location: effectiveLocation,
          roleTokens,
          customPortalUrls,
          includeRemoteInternational,
        })
      : customPortalUrls.length > 0
        ? scrapeMultiBoardJobs({
            primarySearchTerm,
            roleQuery: effectiveRoleQuery,
            location: effectiveLocation,
            roleTokens,
            customPortalUrls,
            includeRemoteInternational: false,
          })
        : Promise.resolve({ jobs: [] as ScrapedBoardJob[], boardSources: [] as ResearchSource[] }),
  ]);

  // Strictly filter remote board jobs by (1) India/Worldwide eligibility, (2) CV seniority & skill match, AND (3) exclusion set
  const seenRemoteUrls = new Set<string>();
  const eligibleRemoteJobs = remoteBoardsResult.jobs
    .filter((job) => {
      if (seenRemoteUrls.has(job.sourceUrl)) return false;
      seenRemoteUrls.add(job.sourceUrl);
      if (isExcludedLead(excludeSet, job.company, job.title, job.sourceUrl)) return false;
      if (!isIndiaOrWorldwideEligibleRemote(job)) return false;
      if (isSeniorityMismatch(job.title, candidateBrief.careerLevel, job.plainText)) return false;
      return true;
    })
    .map((job) => ({
      job,
      score: scoreBoardJob(
        job,
        roleTokens,
        keywordTokens,
        cvSkillTokens,
        locationTokens,
        params.workMode || 'Any'
      ),
    }))
    .filter((entry) => entry.score >= 8)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((entry) => entry.job);

  let remoteLeads: DiscoveredJobLead[] = eligibleRemoteJobs.map((item) => ({
    title: item.title,
    company: item.company,
    location: item.location,
    workMode: item.workMode,
    compensation: item.compensation,
    summary: buildDirectSummary(item.plainText),
    sourceUrl: item.sourceUrl,
    requirements: item.tags.slice(0, 8),
    contactEmail: item.contactEmail || '',
    contactPhone: item.contactPhone || '',
    contactName: '',
    sourcePortal: item.boardName || 'Remote Board',
    postedAt: 'Remote Live',
  }));

  // Verify & upgrade remote leads to direct company HR/official emails (never job-portal/unrelated emails)
  if (remoteLeads.length > 0) {
    remoteLeads = await Promise.all(
      remoteLeads.map(async (lead, idx) => {
        const candidateEmails = lead.contactEmail ? [lead.contactEmail] : [];
        let companyWebsite = '';
        let phone = lead.contactPhone || '';

        if ((!lead.contactEmail || !isHrEmailAddress(lead.contactEmail)) && idx < 3) {
          try {
            const resolved = await resolveCompanyDomainAndCrawl(lead.company, 2800);
            if (resolved.websiteUrl) companyWebsite = resolved.websiteUrl;
            candidateEmails.push(...resolved.emails);
            if (!phone && resolved.phones[0]) phone = resolved.phones[0];
          } catch {
            // ignore
          }
        }

        const classified = classifyAndRankCompanyEmails({
          emails: candidateEmails,
          companyName: lead.company,
          companyWebsiteUrl: companyWebsite,
          scrapedFromOfficialWebsite: Boolean(companyWebsite),
        });

        return {
          ...lead,
          contactEmail: classified.bestEmail.slice(0, 254),
          contactPhone: phone.slice(0, 64),
          contactName: classified.emailType === 'hr_verified' ? 'HR / Recruitment Team' : lead.contactName,
        };
      })
    );
  }

  // Cap generic Kolkata Map direct-outreach entries when live job portals already returned strong results
  const mapLeadsCapped =
    sourceMode === 'google_maps'
      ? mapsResult.leads
      : kolkataSearchResult.leads.length >= 6
        ? mapsResult.leads.slice(0, 2)
        : mapsResult.leads.slice(0, 4);

  // Merge in priority order: 1) Live India Job Portals (LinkedIn, Foundit, Naukri, Apna, Shine, Internshala), 2) Remote Boards, 3) Local Map Outreach
  const seenKeys = new Set<string>();
  const combinedLeads: DiscoveredJobLead[] = [];
  let excludedCount = 0;

  for (const lead of [...kolkataSearchResult.leads, ...remoteLeads, ...mapLeadsCapped]) {
    // Double-check strict connected-portal gate across all merged sources
    const managedPortal = detectManagedPortalKey(lead);
    if (managedPortal && !allowedJobPortals.has(managedPortal)) {
      excludedCount += 1;
      continue;
    }
    // Hard CV-standard seniority filter: NEVER show Team Leader / Manager / Supervisor / 3+ yrs roles for entry/fresher CVs
    if (
      isSeniorityMismatch(
        lead.title,
        candidateBrief.careerLevel,
        `${lead.summary || ''} ${(lead.requirements || []).join(' ')}`
      )
    ) {
      excludedCount += 1;
      continue;
    }
    // Hard CV-domain & Kolkata/Pan-India location filter
    if (
      isDomainOrLocationMismatch({
        jobTitle: lead.title,
        jobLocation: lead.location,
        jobSummary: lead.summary,
        candidateContextText: [
          effectiveRoleQuery,
          candidateBrief.headline,
          ...candidateBrief.recentTitles,
          ...candidateBrief.skills,
          ...(params.profile?.hardGates?.targetRoles || []),
        ].join(' '),
        requestedLocation: effectiveLocation,
      })
    ) {
      excludedCount += 1;
      continue;
    }
    if (isExcludedLead(excludeSet, lead.company, lead.title, lead.sourceUrl)) {
      excludedCount += 1;
      continue;
    }
    const dedupeKey = normalizeLeadExcludeKey(lead.company, lead.title);
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    combinedLeads.push(lead);
  }

  // Automatically compute CV Match Rating (%) & hierarchy rationale for EVERY lead without manual intervention
  const computeAutomaticMatchRating = (lead: DiscoveredJobLead): { rating: number; reason: string } => {
    const titleLower = lead.title.toLowerCase();
    const summaryLower = `${lead.summary} ${lead.requirements.join(' ')}`.toLowerCase();
    const fullLower = `${titleLower} ${summaryLower}`;
    const locLower = lead.location.toLowerCase();

    let rating = 42;
    const reasons: string[] = [];

    // 1. Role title & headline alignment (up to +24)
    const headlineTokens = tokenizeQuery(
      [candidateBrief.headline, ...candidateBrief.recentTitles.slice(0, 3)].join(' ')
    );
    const targetRoleTokens = Array.from(new Set([...roleTokens, ...headlineTokens]));
    let titleMatches = 0;
    let bodyRoleMatches = 0;
    for (const tok of targetRoleTokens) {
      if (titleLower.includes(tok)) titleMatches += 1;
      else if (summaryLower.includes(tok)) bodyRoleMatches += 1;
    }
    const roleBonus = Math.min(24, titleMatches * 8 + Math.min(6, bodyRoleMatches * 2));
    rating += roleBonus;
    if (titleMatches >= 2) reasons.push('Strong role title fit');
    else if (titleMatches === 1) reasons.push('Role aligned');

    // 2. CV Skills & keywords overlap (up to +18)
    const skillPool = Array.from(new Set([...cvSkillTokens, ...keywordTokens]));
    const matchedSkills: string[] = [];
    for (const sk of skillPool) {
      if (sk.length >= 2 && fullLower.includes(sk)) {
        matchedSkills.push(sk);
      }
    }
    const skillBonus = Math.min(18, matchedSkills.length * 4);
    rating += skillBonus;
    if (matchedSkills.length > 0) {
      reasons.push(`${matchedSkills.length} CV skill${matchedSkills.length > 1 ? 's' : ''} matched`);
    }

    // 3. Location priority: Kolkata / West Bengal primary, India secondary, Global Remote tertiary (up to +12)
    if (isKolkataOrWestBengal(lead.location)) {
      rating += 12;
      reasons.push('Kolkata / WB priority');
    } else if (isIndiaLocation(lead.location)) {
      rating += 8;
      reasons.push('India eligible');
    } else if (locLower.includes('worldwide') || locLower.includes('global') || locLower.includes('remote')) {
      rating += 5;
      reasons.push('Remote eligible');
    }

    // 4. Direct company HR contact readiness (up to +7)
    if (lead.contactEmail) {
      rating += isHrEmailAddress(lead.contactEmail) ? 7 : 5;
      reasons.push(isHrEmailAddress(lead.contactEmail) ? 'Verified HR email' : 'Direct company email');
    } else if (lead.contactPhone) {
      rating += 2;
      reasons.push('Direct phone found');
    }

    // 5. Real live job portals (LinkedIn, Foundit, Naukri, Apna, Shine, Internshala) ALWAYS rank ahead of generic map outreach & secondary remote boards
    const matchedPrimaryPortal = detectManagedPortalKey(lead);
    const portalHay = `${lead.sourcePortal || ''} ${lead.sourceUrl || ''}`.toLowerCase();
    if (matchedPrimaryPortal && allowedJobPortals.has(matchedPrimaryPortal)) {
      rating += 10;
    } else if (/foundit/i.test(portalHay)) {
      rating += 9;
    } else if (/kolkata map|google maps/i.test(portalHay) || /\(direct local outreach\)/i.test(lead.title)) {
      rating -= 16;
    } else if (/remotive|arbeitnow|weworkremotely|remoteok|remote board/i.test(portalHay)) {
      rating -= 6;
    }

    const maxAllowedRating = titleMatches === 0 ? 68 : titleMatches === 1 && skillBonus === 0 ? 82 : 97;
    const clamped = Math.max(35, Math.min(maxAllowedRating, Math.round(rating)));
    const reasonText = reasons.slice(0, 3).join(' · ') || 'CV profile baseline match';
    return { rating: clamped, reason: reasonText };
  };

  const ratedLeads: DiscoveredJobLead[] = combinedLeads.map((lead) => {
    const { rating, reason } = computeAutomaticMatchRating(lead);
    return {
      ...lead,
      matchRating: rating,
      matchReason: reason,
    };
  });

  // Sort strictly by Automatic Match Rating (%) hierarchy descending (Kolkata + HR email as tie-breaker)
  ratedLeads.sort((a, b) => {
    const ratingDiff = (b.matchRating ?? 0) - (a.matchRating ?? 0);
    if (ratingDiff !== 0) return ratingDiff;
    const tieScore = (l: DiscoveredJobLead) =>
      (isKolkataOrWestBengal(l.location) ? 20 : isIndiaLocation(l.location) ? 10 : 0) +
      (l.contactEmail ? 8 : 0) +
      (l.contactPhone ? 3 : 0);
    return tieScore(b) - tieScore(a);
  });

  // Enforce max 2 roles per company in a single discovery batch so diverse employers surface
  const finalLeads: DiscoveredJobLead[] = [];
  const companyCounts = new Map<string, number>();
  for (const lead of ratedLeads) {
    if (finalLeads.length >= 16) break;
    const compKey = lead.company.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24);
    const count = companyCounts.get(compKey) || 0;
    if (compKey && count >= 2) continue;
    companyCounts.set(compKey, count + 1);
    finalLeads.push(lead);
  }
  const portalBreakdown: Record<string, number> = {};
  for (const l of finalLeads) {
    const p = l.sourcePortal || 'Web';
    portalBreakdown[p] = (portalBreakdown[p] || 0) + 1;
  }

  // Merge all grounding sources (LinkedIn + Shine + Apna + Internshala + Maps + active remote boards)
  const activeBoardNames = new Set(eligibleRemoteJobs.map((j) => j.boardName));
  const usedBoardSources = remoteBoardsResult.boardSources.filter((src) =>
    Array.from(activeBoardNames).some((bn) => src.title.toLowerCase().includes(bn.toLowerCase()))
  );

  const sourceSeen = new Set<string>();
  const allSources: ResearchSource[] = [];
  for (const src of [...kolkataSearchResult.sources, ...mapsResult.sources, ...usedBoardSources]) {
    if (!src.url || sourceSeen.has(src.url)) continue;
    sourceSeen.add(src.url);
    allSources.push(src);
  }

  // Permanently record newly surfaced openings in per-user discovery log so exact company+role pairs never repeat
  if (finalLeads.length > 0 && params.freshOnly !== false) {
    recordDiscoveryHistoryBatch(
      effectiveAccountEmail,
      finalLeads.map((l) => ({
        company: l.company,
        title: l.title,
        sourceUrl: l.sourceUrl,
        sourcePortal: l.sourcePortal,
      })),
      'seen'
    );
  }

  return {
    leads: finalLeads,
    sources: allSources.slice(0, 16),
    pageUsed,
    excludedCount,
    historyExcludedCount,
    portalBreakdown,
    connectedPortalsUsed,
    skippedDisconnectedPortals,
    searchedAlternativeRoles: cvSearchPlan.allQueries,
  };
}

// ============================================================================
// CONTACT LOOKUP HELPER: Deep Email & Phone Harvester (Website Crawler + Search + Google Maps)
// ============================================================================
const GENERIC_JOB_BOARD_HOSTS = [
  'linkedin.com',
  'naukri.com',
  'indeed.com',
  'glassdoor.com',
  'wellfound.com',
  'angel.co',
  'remotive.com',
  'arbeitnow.com',
  'jobicy.com',
  'himalayas.app',
  'themuse.com',
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'workable.com',
  'myworkdayjobs.com',
  'smartrecruiters.com',
  'bamboohr.com',
  'recruitee.com',
  'jobvite.com',
  'icims.com',
  'ziprecruiter.com',
  'monster.com',
  'foundit.in',
  'shine.com',
  'apna.co',
  'workindia.in',
  'instahyre.com',
  'internshala.com',
  'remoteok.com',
  'weworkremotely.com',
  'google.com',
  'maps.google.com',
];

function isCompanyOwnDomain(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (GENERIC_JOB_BOARD_HOSTS.some((board) => host === board || host.endsWith(`.${board}`))) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export async function findCompanyContact(params: {
  company: string;
  title?: string;
  sourceUrl?: string;
  description?: string;
  location?: string;
}): Promise<{
  contactEmail: string;
  contactPhone: string;
  contactName: string;
  emailType: ClassifiedEmailType;
  companyWebsite: string;
  companyAddress: string;
  sourceNote: string;
}> {
  const company = (params.company || '').trim();
  const title = (params.title || '').trim();
  const sourceUrl = (params.sourceUrl || '').trim();
  const description = (params.description || '').trim();
  const location = (params.location || '').trim();

  const collectedEmails: string[] = [];
  const collectedPhones: string[] = [];
  let contactName = '';
  let companyWebsite = '';
  let companyAddress = '';
  let scrapedOfficialSite = false;
  const notes: string[] = [];

  const hasHrSoFar = () =>
    classifyAndRankCompanyEmails({
      emails: collectedEmails,
      companyName: company,
      companyWebsiteUrl: companyWebsite,
      scrapedFromOfficialWebsite: scrapedOfficialSite,
    }).emailType === 'hr_verified';

  // 1. Extract directly from description text (including any embedded Official Website URL)
  if (description) {
    const direct = extractContactsFromHtmlOrText({ text: description });
    if (direct.emails.length > 0) {
      collectedEmails.push(...direct.emails);
      notes.push('job description');
    }
    if (direct.phones.length > 0) {
      collectedPhones.push(...direct.phones);
    }
    const siteMatch = description.match(/Official Website:\s*(https?:\/\/[^\s|]+)/i);
    if (siteMatch?.[1] && isCompanyOwnDomain(siteMatch[1])) {
      companyWebsite = siteMatch[1].trim();
    }
  }

  // 2. Resolve the company's REAL official website from sourceUrl (NOT job portal footer!) and crawl its Careers/HR/Contact pages
  if (sourceUrl) {
    try {
      const companyOrigin = isCompanyOwnDomain(sourceUrl);
      if (companyOrigin) {
        companyWebsite = companyWebsite || sourceUrl;
        const crawled = await crawlCompanyWebsiteForContacts(sourceUrl, 5000, company);
        scrapedOfficialSite = true;
        collectedEmails.push(...crawled.emails);
        collectedPhones.push(...crawled.phones);
        if (crawled.companyAddress) companyAddress = crawled.companyAddress;
        if (crawled.emails.length > 0 || crawled.phones.length > 0) {
          notes.push('official company website');
        }
      } else {
        // Job portal page (e.g., Internshala): NEVER trust portal chrome emails; extract the company's own website link instead!
        const detailExtract = await extractCompanyWebsiteFromJobPage(sourceUrl, 4500);
        collectedEmails.push(...detailExtract.emails);
        collectedPhones.push(...detailExtract.phones);

        const targetCompanySite =
          (detailExtract.websiteUrl && isCompanyOwnDomain(detailExtract.websiteUrl) ? detailExtract.websiteUrl : '') ||
          companyWebsite;

        if (targetCompanySite) {
          companyWebsite = targetCompanySite;
          const crawled = await crawlCompanyWebsiteForContacts(targetCompanySite, 5000, company);
          scrapedOfficialSite = true;
          collectedEmails.push(...crawled.emails);
          collectedPhones.push(...crawled.phones);
          if (crawled.companyAddress) companyAddress = crawled.companyAddress;
          if (crawled.emails.length > 0 || crawled.phones.length > 0) {
            notes.push('official company website');
          }
        }
      }
    } catch {
      // Ignore unreachable/login-walled URLs gracefully
    }
  }

  // 2B. If we STILL don't have the company's official website or a verified HR email, resolve the company domain directly (zero-quota!)
  if (company && company.toLowerCase() !== 'unknown company' && (!companyWebsite || !hasHrSoFar() || collectedPhones.length === 0)) {
    try {
      if (companyWebsite && !scrapedOfficialSite) {
        const crawled = await crawlCompanyWebsiteForContacts(companyWebsite, 4500, company);
        scrapedOfficialSite = true;
        collectedEmails.push(...crawled.emails);
        collectedPhones.push(...crawled.phones);
        if (crawled.companyAddress) companyAddress = crawled.companyAddress;
        if (crawled.emails.length > 0) notes.push('official company website');
      } else if (!companyWebsite) {
        const resolved = await resolveCompanyDomainAndCrawl(company, 4000);
        if (resolved.websiteUrl) {
          companyWebsite = resolved.websiteUrl;
          scrapedOfficialSite = true;
        }
        if (resolved.companyAddress && !companyAddress) companyAddress = resolved.companyAddress;
        collectedEmails.push(...resolved.emails);
        collectedPhones.push(...resolved.phones);
        if (resolved.emails.length > 0 || resolved.phones.length > 0) {
          notes.push('official company website');
        }
      }
    } catch {
      // ignore
    }
  }

  // 3. Public web lookup via Gemini Google Search Grounding (specifically targeting the company's direct HR/careers email & official website)
  if (company && company.toLowerCase() !== 'unknown company' && (!hasHrSoFar() || collectedPhones.length === 0) && hasGeminiKey()) {
    try {
      const searchPrompt = [
        `Find the OFFICIAL company website URL, official office address, direct HR / Careers / Recruitment email address, and official phone number for "${company}"${location ? ` in ${location}` : ''}${title ? ` (hiring for "${title}")` : ''}.`,
        'CRITICAL RULES:',
        '- ONLY return email addresses belonging to this actual company (preferring hr@, careers@, recruitment@, jobs@, talent@, hiring@ on their official domain).',
        '- NEVER return job portal emails (NO internshala.com, naukri.com, linkedin.com, indeed.com, complaints@, or grievance@).',
        '- NEVER invent or guess an email address or phone number. If not publicly found, return "".',
        'Return ONLY a raw JSON object: { "contactEmail": string, "contactPhone": string, "contactName": string, "websiteUrl": string, "companyAddress": string }',
      ].join('\n');

      const response = await generateGeminiWithFallback({
        contents: searchPrompt,
        config: { tools: [{ googleSearch: {} }] },
      });

      const parsed = safeJsonParse<{
        contactEmail?: string;
        contactPhone?: string;
        contactName?: string;
        websiteUrl?: string;
        companyAddress?: string;
      }>(response.text, 'Contact lookup returned unreadable format.');

      const checked = extractContactsFromHtmlOrText({
        text: `${parsed.contactEmail || ''} ${parsed.contactPhone || ''}`,
      });

      if (checked.emails.length > 0) {
        collectedEmails.push(...checked.emails);
        notes.push('public web search');
      }
      if (checked.phones.length > 0) {
        collectedPhones.push(...checked.phones);
      }
      if (!contactName && parsed.contactName?.trim()) {
        contactName = parsed.contactName.trim().slice(0, 120);
      }
      if (!companyAddress && parsed.companyAddress?.trim()) {
        companyAddress = parsed.companyAddress.trim().slice(0, 220);
      }

      if (parsed.websiteUrl && (!hasHrSoFar() || collectedPhones.length === 0)) {
        const origin = isCompanyOwnDomain(parsed.websiteUrl);
        if (origin) {
          companyWebsite = companyWebsite || parsed.websiteUrl;
          const crawled = await crawlCompanyWebsiteForContacts(parsed.websiteUrl, 5000, company);
          scrapedOfficialSite = true;
          collectedEmails.push(...crawled.emails);
          collectedPhones.push(...crawled.phones);
          if (!companyAddress && crawled.companyAddress) companyAddress = crawled.companyAddress;
          if (crawled.emails.length > 0) notes.push('official company careers page');
        }
      }
    } catch {
      // Gracefully skip if search grounding quota is temporarily unavailable
    }
  }

  // 4. Google Maps fallback when company website, address, phone, or HR email is still missing
  if (company && company.toLowerCase() !== 'unknown company' && (!hasHrSoFar() || collectedPhones.length === 0) && hasGeminiKey()) {
    try {
      const useKolkata = !location || isKolkataOrWestBengal(location);
      const mapsRes = await generateGeminiWithFallback(
        {
          contents: `What is the official Google Maps office address, phone number, and official company website URL for "${company}"${location ? ` in ${location}` : ' in Kolkata, West Bengal, India'}? List the exact address, phone number, and website URL cleanly.`,
          config: {
            tools: [{ googleMaps: {} }],
            ...(useKolkata
              ? {
                  toolConfig: {
                    retrievalConfig: {
                      latLng: { latitude: 22.5726, longitude: 88.3639 },
                    },
                  },
                }
              : {}),
          },
        },
        ['gemini-2.5-flash']
      );
      const text = mapsRes.text || '';
      const fromMaps = extractContactsFromHtmlOrText({ text });
      collectedEmails.push(...fromMaps.emails);
      collectedPhones.push(...fromMaps.phones);

      if (!hasHrSoFar()) {
        const urlMatch = text.match(/https?:\/\/[^\s)>"']+/i);
        if (urlMatch?.[0]) {
          const cleanUrl = urlMatch[0].replace(/[.,;]+$/, '');
          const origin = isCompanyOwnDomain(cleanUrl);
          if (origin) {
            companyWebsite = companyWebsite || cleanUrl;
            const crawled = await crawlCompanyWebsiteForContacts(cleanUrl, 4500, company);
            scrapedOfficialSite = true;
            collectedEmails.push(...crawled.emails);
            collectedPhones.push(...crawled.phones);
            if (!companyAddress && crawled.companyAddress) companyAddress = crawled.companyAddress;
            if (crawled.emails.length > 0) notes.push('Google Maps official website');
          }
        }
      }
    } catch {
      // Gracefully ignore Maps lookup failures
    }
  }

  // Final strict classification: verify email belongs to the actual company and prefer HR/Careers inbox!
  const classified = classifyAndRankCompanyEmails({
    emails: collectedEmails,
    companyName: company,
    companyWebsiteUrl: companyWebsite,
    scrapedFromOfficialWebsite: scrapedOfficialSite,
  });

  const finalEmail = classified.bestEmail;
  const finalPhone = extractContactsFromHtmlOrText({ text: collectedPhones.join(' ') }).phones[0] || collectedPhones[0] || '';
  const finalName = contactName || (classified.emailType === 'hr_verified' ? 'HR / Recruitment Team' : '');

  const uniqueNotes = Array.from(new Set(notes));
  const siteHost = (() => {
    try {
      return companyWebsite ? new URL(companyWebsite).hostname.replace(/^www\./, '') : '';
    } catch {
      return '';
    }
  })();

  let sourceNote =
    'No verified direct company email or phone was published publicly yet—check the company website or enter HR email manually below.';
  if (finalEmail) {
    if (classified.emailType === 'hr_verified') {
      sourceNote = `Verified Company HR / Careers email (${siteHost || uniqueNotes.join(' & ') || 'company website'}).`;
    } else if (classified.emailType === 'company_general') {
      sourceNote = `Official company contact email from ${siteHost || uniqueNotes.join(' & ') || 'company website'} (no separate hr@/careers@ address was listed publicly).`;
    } else {
      sourceNote = `Hiring contact email found from ${siteHost || uniqueNotes.join(' & ') || 'company listing'}.`;
    }
  } else if (finalPhone) {
    sourceNote = `Found company phone from ${siteHost || uniqueNotes.join(' & ') || 'official listing'}, but no direct HR email was published.`;
  }

  return {
    contactEmail: finalEmail.slice(0, 254),
    contactPhone: finalPhone.slice(0, 64),
    contactName: finalName.slice(0, 120),
    emailType: classified.emailType,
    companyWebsite: companyWebsite.slice(0, 400),
    companyAddress: companyAddress.slice(0, 220),
    sourceNote,
  };
}

// ============================================================================
// STAGE 2B: /scrape — Ingest Job Posting from Public URL (Cheerio + JSON-LD)
// ============================================================================
export async function ingestJobFromUrl(rawUrl: string) {
  const { text, finalUrl, rawHtml, emails, phones } = await fetchPublicPageText(rawUrl);

  const jsonLd = extractJsonLdJobPosting(rawHtml);
  const effectiveText =
    jsonLd?.description && jsonLd.description.length > 120
      ? [
          jsonLd.title ? `Title: ${jsonLd.title}` : '',
          jsonLd.company ? `Company: ${jsonLd.company}` : '',
          jsonLd.location ? `Location: ${jsonLd.location}` : '',
          jsonLd.compensation ? `Compensation: ${jsonLd.compensation}` : '',
          jsonLd.description,
        ]
          .filter(Boolean)
          .join('\n')
      : text;

  if (effectiveText.length < 80) {
    throw new PipelineError(
      'This URL appears to be behind a login wall, requires interactive JavaScript, or blocked automated reading. Copy the job description and use the Paste Description tab instead.',
      422,
      'URL_UNREADABLE'
    );
  }

  let preEmails = [...(jsonLd?.contactEmail ? [jsonLd.contactEmail] : []), ...emails];
  let prePhones = [...(jsonLd?.contactPhone ? [jsonLd.contactPhone] : []), ...phones];

  // If the job page didn't expose email/phone directly and it's on the company's own site, crawl Contact/Careers links
  if (preEmails.length === 0 || prePhones.length === 0) {
    const companyOrigin = isCompanyOwnDomain(finalUrl);
    if (companyOrigin) {
      try {
        const siteContacts = await crawlCompanyWebsiteForContacts(companyOrigin, 4500);
        preEmails = [...preEmails, ...siteContacts.emails];
        prePhones = [...prePhones, ...siteContacts.phones];
      } catch {
        // ignore site contact errors
      }
    }
  }

  return parseJobFromText(effectiveText, finalUrl, {
    preExtractedEmails: preEmails,
    preExtractedPhones: prePhones,
  });
}

// ============================================================================
// STAGE 2C: /scrape — Parse Pasted Job Description
// ============================================================================
export async function parseJobFromText(
  rawText: string,
  optionalUrl?: string,
  hints?: { preExtractedEmails?: string[]; preExtractedPhones?: string[] }
) {
  const trimmed = (rawText || '').trim();
  if (trimmed.length < 40) {
    throw new PipelineError('Please paste the job description text (at least a few sentences).', 400, 'INPUT_TOO_SHORT');
  }
  const safeUrl = optionalUrl?.trim() ? assertSafePublicUrl(optionalUrl) : '';
  const directContacts = extractContactsFromHtmlOrText({ text: trimmed });
  const hintEmails = [...(hints?.preExtractedEmails || []), ...directContacts.emails];
  const hintPhones = [...(hints?.preExtractedPhones || []), ...directContacts.phones];

  const parsed = await runStructuredJsonStage<Record<string, unknown>>({
    systemInstruction:
      'You extract structured job postings cleanly without inventing details not stated in the posting. Extract any hiring/recruiter email address, phone number, and contact person name if present.',
    prompt: `Normalize the job posting into structured metadata, contact info (only if present in text), and clean requirements lists.\n\nJOB POSTING TEXT:\n${trimmed.slice(0, 30000)}`,
    fallbackMsg: 'Could not parse the pasted job description.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        company: { type: Type.STRING },
        location: { type: Type.STRING },
        workMode: { type: Type.STRING },
        compensation: { type: Type.STRING },
        contactEmail: { type: Type.STRING },
        contactPhone: { type: Type.STRING },
        contactName: { type: Type.STRING },
        cleanedDescription: { type: Type.STRING },
        requirements: { type: Type.ARRAY, items: { type: Type.STRING } },
        niceToHaves: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: [
        'title',
        'company',
        'location',
        'workMode',
        'compensation',
        'contactEmail',
        'contactPhone',
        'contactName',
        'cleanedDescription',
        'requirements',
        'niceToHaves',
      ],
    },
  });

  const llmContacts = extractContactsFromHtmlOrText({
    text: `${String(parsed.contactEmail || '')} ${String(parsed.contactPhone || '')}`,
  });

  const title = String(parsed.title || 'Untitled Role').slice(0, 240);
  const company = String(parsed.company || 'Unknown Company').slice(0, 180);

  let contactEmail = hintEmails[0] || llmContacts.emails[0] || '';
  let contactPhone = hintPhones[0] || llmContacts.phones[0] || '';
  let contactName = String(parsed.contactName || '').trim().slice(0, 120);

  // If the posting itself didn't include email or phone, try a quick automatic public company lookup
  if ((!contactEmail || !contactPhone) && company && company !== 'Unknown Company') {
    try {
      const lookedUp = await findCompanyContact({
        company,
        title,
        sourceUrl: '', // already fetched above if from URL
        description: '',
      });
      if (!contactEmail && lookedUp.contactEmail) contactEmail = lookedUp.contactEmail;
      if (!contactPhone && lookedUp.contactPhone) contactPhone = lookedUp.contactPhone;
      if (!contactName && lookedUp.contactName) contactName = lookedUp.contactName;
    } catch {
      // Do not block job import if lookup fails
    }
  }

  const rawMode = String(parsed.workMode || 'Unspecified');
  return {
    title,
    company,
    location: String(parsed.location || 'Unspecified').slice(0, 180),
    workMode: (['Remote', 'Hybrid', 'Onsite', 'Unspecified'].includes(rawMode)
      ? rawMode
      : 'Unspecified') as JobApplication['workMode'],
    compensation: String(parsed.compensation || 'Not disclosed').slice(0, 160),
    sourceUrl: safeUrl,
    description: String(parsed.cleanedDescription || trimmed).slice(0, 34000),
    requirements: Array.isArray(parsed.requirements)
      ? parsed.requirements.slice(0, 35).map((r) => String(r).slice(0, 500))
      : [],
    niceToHaves: Array.isArray(parsed.niceToHaves)
      ? parsed.niceToHaves.slice(0, 25).map((r) => String(r).slice(0, 500))
      : [],
    contactEmail: contactEmail.slice(0, 254),
    contactPhone: contactPhone.slice(0, 64),
    contactName: contactName.slice(0, 120),
  };
}

// ============================================================================
// STAGE 3: /rank — Hard-Gate & 5-Dimension Fit Evaluation
// ============================================================================
export async function evaluateJobFit(profile: CandidateProfile, job: JobApplication): Promise<FitEvaluation> {
  const candidateBrief = inferCandidateProfileBrief(profile);
  const prompt = `Evaluate candidate fit for this role using strict hard-gate rules and five transparent scoring dimensions.

CANDIDATE PROFILE:
${JSON.stringify(
  {
    fullName: profile.fullName,
    headline: profile.headline,
    inferredCareerLevel: candidateBrief.careerLevel,
    location: profile.location,
    summary: profile.summary,
    skills: profile.skills,
    experiences: profile.experiences,
    projects: profile.projects,
    education: profile.education,
    hardGates: profile.hardGates,
  },
  null,
  2
)}

JOB POSTING:
${JSON.stringify(
  {
    title: job.title,
    company: job.company,
    location: job.location,
    workMode: job.workMode,
    compensation: job.compensation,
    requirements: job.requirements,
    niceToHaves: job.niceToHaves,
    description: job.description.slice(0, 12000),
  },
  null,
  2
)}

SCORING INSTRUCTIONS:
1. Check every configured Hard Gate (Work Mode, Location, Minimum Compensation, Visa/Authorization, Deal-Breakers, Role Seniority). Mark each gate "pass", "warn" (if info is missing/ambiguous), or "fail" (clear violation). CRITICAL: If inferredCareerLevel is "entry" (fresher / 0-2 yrs) and the job is Manager, Senior Manager, Lead, Director, or requires 3+ years of experience, you MUST mark "Role Seniority" as "fail" and set verdict to "Skip".
2. Score 5 dimensions from 0 to 100:
   - "Core Skills Match"
   - "Experience Depth & Seniority"
   - "Domain & Problem Fit"
   - "Logistics & Compensation"
   - "Career Trajectory Alignment"
3. Compute overallScore (0-100). If any hard gate is "fail", cap verdict at "Stretch" or "Skip".
4. Choose verdict strictly from: "Strong Match", "Worth Tailoring", "Stretch", "Skip".
5. Be brutally honest—this workflow succeeds by skipping low-probability roles and focusing deep effort on high-fit roles.`;

  const parsed = await runStructuredJsonStage<Omit<FitEvaluation, 'evaluatedAt'>>({
    systemInstruction:
      'You are a candid technical recruiting advisor implementing a selective job-search fit filter. Never inflate scores; highlight real gaps clearly.',
    prompt,
    fallbackMsg: 'Could not generate fit evaluation report.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        overallScore: { type: Type.INTEGER },
        verdict: { type: Type.STRING },
        hardGatesPassed: { type: Type.BOOLEAN },
        hardGateChecks: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              gate: { type: Type.STRING },
              status: { type: Type.STRING },
              reason: { type: Type.STRING },
            },
            required: ['gate', 'status', 'reason'],
          },
        },
        dimensions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              score: { type: Type.INTEGER },
              rationale: { type: Type.STRING },
            },
            required: ['name', 'score', 'rationale'],
          },
        },
        strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
        gaps: { type: Type.ARRAY, items: { type: Type.STRING } },
        positioningAngle: { type: Type.STRING },
      },
      required: [
        'overallScore',
        'verdict',
        'hardGatesPassed',
        'hardGateChecks',
        'dimensions',
        'strengths',
        'gaps',
        'positioningAngle',
      ],
    },
  });

  const allowedVerdicts = ['Strong Match', 'Worth Tailoring', 'Stretch', 'Skip'] as const;
  const verdict = allowedVerdicts.includes(parsed.verdict) ? parsed.verdict : 'Worth Tailoring';

  return {
    overallScore: Math.max(0, Math.min(100, Math.round(Number(parsed.overallScore) || 0))),
    verdict,
    hardGatesPassed: Boolean(parsed.hardGatesPassed),
    hardGateChecks: (parsed.hardGateChecks || []).map((g) => ({
      gate: g.gate,
      status: (['pass', 'warn', 'fail'].includes(g.status) ? g.status : 'warn') as 'pass' | 'warn' | 'fail',
      reason: g.reason,
    })),
    dimensions: (parsed.dimensions || []).map((d) => ({
      name: d.name,
      score: Math.max(0, Math.min(100, Math.round(Number(d.score) || 0))),
      rationale: d.rationale,
    })),
    strengths: parsed.strengths || [],
    gaps: parsed.gaps || [],
    positioningAngle: parsed.positioningAngle || '',
    evaluatedAt: new Date().toISOString(),
  };
}

// ============================================================================
// STAGE 4A: /apply (Drafter Agent) — Truthful Tailored CV & Cover Letter
// ============================================================================
export async function draftApplicationPackage(
  profile: CandidateProfile,
  job: JobApplication,
  evaluation?: FitEvaluation | null
): Promise<TailoredPackage> {
  const todayStr = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const prompt = `Draft a tailored, ATS-clean CV and focused Cover Letter for the target job using ONLY verified facts from the Candidate Profile.

NON-NEGOTIABLE TRUTHFULNESS CONTRACT:
${profile.hardGates.truthfulnessRule || 'Never invent tools, employers, dates, degrees, or metrics.'}
- You may reorder, emphasize, and sharpen phrasing using terminology from the job posting ONLY when the candidate's actual experience genuinely supports it.
- Keep CV bullets concise, impact-oriented, and fit comfortably on 1 to 2 clean A4 pages.
- Keep Cover Letter crisp (3–4 short paragraphs, human tone, zero robotic clichés like "I am writing to express my enthusiastic interest").

CANDIDATE PROFILE (SOURCE OF TRUTH):
${JSON.stringify(
  {
    fullName: profile.fullName,
    headline: profile.headline,
    email: profile.email,
    phone: profile.phone,
    location: profile.location,
    portfolioUrl: profile.portfolioUrl,
    linkedinUrl: profile.linkedinUrl,
    summary: profile.summary,
    skills: profile.skills,
    experiences: profile.experiences,
    projects: profile.projects,
    education: profile.education,
  },
  null,
  2
)}

TARGET JOB:
${JSON.stringify(
  {
    title: job.title,
    company: job.company,
    location: job.location,
    workMode: job.workMode,
    requirements: job.requirements,
    niceToHaves: job.niceToHaves,
    description: job.description.slice(0, 12000),
  },
  null,
  2
)}

${evaluation ? `FIT EVALUATION POSITIONING ANGLE:\n${evaluation.positioningAngle}\nSTRENGTHS: ${evaluation.strengths.join('; ')}\nGAPS TO ADDRESS HONESTLY: ${evaluation.gaps.join('; ')}` : ''}

DATE FOR COVER LETTER: ${todayStr}`;

  const parsed = await runStructuredJsonStage<Omit<TailoredPackage, 'revisionCount' | 'generatedAt'>>({
    systemInstruction:
      'You are the Drafter Agent in a dual-agent job application workbench. Craft sharp, truthful, ATS-friendly CVs and human-sounding cover letters grounded strictly in verified candidate facts.',
    prompt,
    fallbackMsg: 'Could not generate tailored CV and cover letter.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        cv: {
          type: Type.OBJECT,
          properties: {
            fullName: { type: Type.STRING },
            headline: { type: Type.STRING },
            contactLine: { type: Type.STRING },
            summary: { type: Type.STRING },
            skills: { type: Type.ARRAY, items: { type: Type.STRING } },
            experiences: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  role: { type: Type.STRING },
                  company: { type: Type.STRING },
                  location: { type: Type.STRING },
                  dates: { type: Type.STRING },
                  bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['role', 'company', 'location', 'dates', 'bullets'],
              },
            },
            projects: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING },
                  context: { type: Type.STRING },
                  dates: { type: Type.STRING },
                  summary: { type: Type.STRING },
                },
                required: ['name', 'context', 'dates', 'summary'],
              },
            },
            education: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  degree: { type: Type.STRING },
                  institution: { type: Type.STRING },
                  dates: { type: Type.STRING },
                  details: { type: Type.STRING },
                },
                required: ['degree', 'institution', 'dates', 'details'],
              },
            },
          },
          required: [
            'fullName',
            'headline',
            'contactLine',
            'summary',
            'skills',
            'experiences',
            'projects',
            'education',
          ],
        },
        coverLetter: {
          type: Type.OBJECT,
          properties: {
            date: { type: Type.STRING },
            recipientLine: { type: Type.STRING },
            salutation: { type: Type.STRING },
            opening: { type: Type.STRING },
            bodyParagraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
            closing: { type: Type.STRING },
            signOff: { type: Type.STRING },
          },
          required: [
            'date',
            'recipientLine',
            'salutation',
            'opening',
            'bodyParagraphs',
            'closing',
            'signOff',
          ],
        },
        tailoringNotes: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['cv', 'coverLetter', 'tailoringNotes'],
    },
  });

  return {
    ...parsed,
    revisionCount: 0,
    generatedAt: new Date().toISOString(),
  };
}

// ============================================================================
// STAGE 4B: /apply (Independent Reviewer Agent + Live Company Research)
// ============================================================================
export async function reviewApplicationPackage(
  profile: CandidateProfile,
  job: JobApplication,
  tailoredPackage: TailoredPackage
): Promise<ReviewAudit> {
  // Pass 1: Live Company Research using Gemini Google Search Grounding (when GEMINI_API_KEY is available)
  let companyResearchText = '';
  let companySources: ResearchSource[] = [];

  if (hasGeminiKey()) {
    try {
      const researchResponse = await generateGeminiWithFallback({
        contents: `Research the company "${job.company}" in the context of hiring for "${job.title}".
Summarize in concise prose:
1. Core products, business model, and recent news or engineering/product priorities.
2. Culture, engineering/working values, and what makes candidates stand out there.
Be factual and concise (under 250 words).`,
        config: {
          tools: [{ googleSearch: {} }],
        },
      });
      companyResearchText = (researchResponse.text || '').trim();
      companySources = extractGroundingSources(researchResponse);
    } catch {
      companyResearchText = '';
      companySources = [];
    }
  }

  // Pass 2: Adversarial Reviewer Audit (Truthfulness + ATS + Company Alignment)
  const auditPrompt = `You are an independent, skeptical Reviewer Agent auditing an application draft before a human submits it.

Compare the DRAFTED CV & COVER LETTER against:
1. MASTER CANDIDATE PROFILE (Source of Truth) — flag ANY invented metric, exaggerated scope, unsupported skill, or altered title/date!
2. TARGET JOB DESCRIPTION — score ATS keyword match (0-100), list matched keywords and important missing keywords (only note missing keywords that genuinely matter for the role).
3. LIVE COMPANY RESEARCH — evaluate whether the cover letter and summary actually resonate with what ${job.company} cares about right now.

MASTER CANDIDATE PROFILE:
${JSON.stringify(
  {
    headline: profile.headline,
    summary: profile.summary,
    skills: profile.skills,
    experiences: profile.experiences,
    projects: profile.projects,
    education: profile.education,
  },
  null,
  2
)}

TARGET JOB:
${JSON.stringify(
  {
    title: job.title,
    company: job.company,
    requirements: job.requirements,
    niceToHaves: job.niceToHaves,
    description: job.description.slice(0, 10000),
  },
  null,
  2
)}

LIVE COMPANY RESEARCH:
${companyResearchText || 'No additional live search details returned; rely strictly on job description and verified knowledge.'}

DRAFTED APPLICATION PACKAGE:
${JSON.stringify(tailoredPackage, null, 2)}

Provide sharp, concrete, actionable critiques with unique IDs ("crit-1", "crit-2", etc.).`;

  const parsed = await runStructuredJsonStage<Omit<ReviewAudit, 'companySources' | 'reviewedAt'>>({
    systemInstruction:
      'You are a strict hiring manager and fact-checking reviewer. Protect the candidate from hallucinated claims and generic fluff while improving ATS alignment.',
    prompt: auditPrompt,
    fallbackMsg: 'Could not complete reviewer audit.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        companySummary: { type: Type.STRING },
        companyCultureSignals: { type: Type.ARRAY, items: { type: Type.STRING } },
        atsScore: { type: Type.INTEGER },
        matchedKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
        missingKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
        truthfulnessScore: { type: Type.INTEGER },
        truthfulnessFlags: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              severity: { type: Type.STRING },
              section: { type: Type.STRING },
              claim: { type: Type.STRING },
              issue: { type: Type.STRING },
              recommendation: { type: Type.STRING },
            },
            required: ['severity', 'section', 'claim', 'issue', 'recommendation'],
          },
        },
        critiqueItems: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              target: { type: Type.STRING },
              priority: { type: Type.STRING },
              issue: { type: Type.STRING },
              suggestedFix: { type: Type.STRING },
            },
            required: ['id', 'target', 'priority', 'issue', 'suggestedFix'],
          },
        },
        overallVerdict: { type: Type.STRING },
      },
      required: [
        'companySummary',
        'companyCultureSignals',
        'atsScore',
        'matchedKeywords',
        'missingKeywords',
        'truthfulnessScore',
        'truthfulnessFlags',
        'critiqueItems',
        'overallVerdict',
      ],
    },
  });

  return {
    companySummary: parsed.companySummary || companyResearchText,
    companyCultureSignals: parsed.companyCultureSignals || [],
    companySources,
    atsScore: Math.max(0, Math.min(100, Math.round(Number(parsed.atsScore) || 0))),
    matchedKeywords: parsed.matchedKeywords || [],
    missingKeywords: parsed.missingKeywords || [],
    truthfulnessScore: Math.max(0, Math.min(100, Math.round(Number(parsed.truthfulnessScore) || 100))),
    truthfulnessFlags: (parsed.truthfulnessFlags || []).map((f) => ({
      ...f,
      severity: (['high', 'medium', 'low'].includes(f.severity) ? f.severity : 'medium') as
        | 'high'
        | 'medium'
        | 'low',
    })),
    critiqueItems: (parsed.critiqueItems || []).map((c, idx) => ({
      id: c.id || `crit-${idx + 1}`,
      target: (['cv', 'coverLetter', 'both'].includes(c.target) ? c.target : 'both') as
        | 'cv'
        | 'coverLetter'
        | 'both',
      priority: (['high', 'medium', 'low'].includes(c.priority) ? c.priority : 'medium') as
        | 'high'
        | 'medium'
        | 'low',
      issue: c.issue,
      suggestedFix: c.suggestedFix,
    })),
    overallVerdict: parsed.overallVerdict || 'Review complete.',
    reviewedAt: new Date().toISOString(),
  };
}

// ============================================================================
// STAGE 4C: /apply (Revision Loop) — Apply Reviewer Critiques Truthfully
// ============================================================================
export async function reviseApplicationPackage(
  profile: CandidateProfile,
  job: JobApplication,
  tailoredPackage: TailoredPackage,
  reviewAudit: ReviewAudit,
  extraInstructions?: string
): Promise<TailoredPackage> {
  const prompt = `Revise the drafted CV and Cover Letter to resolve ALL truthfulness flags and incorporate the reviewer's high-impact improvements and company context—while remaining 100% faithful to the Master Candidate Profile.

MASTER CANDIDATE PROFILE (ABSOLUTE SOURCE OF TRUTH):
${JSON.stringify(
  {
    fullName: profile.fullName,
    headline: profile.headline,
    email: profile.email,
    phone: profile.phone,
    location: profile.location,
    portfolioUrl: profile.portfolioUrl,
    linkedinUrl: profile.linkedinUrl,
    summary: profile.summary,
    skills: profile.skills,
    experiences: profile.experiences,
    projects: profile.projects,
    education: profile.education,
  },
  null,
  2
)}

TARGET JOB: ${job.title} at ${job.company}

CURRENT DRAFT:
${JSON.stringify(tailoredPackage, null, 2)}

REVIEWER AUDIT TO ADDRESS:
- Company Context: ${reviewAudit.companySummary}
- Missing ATS Keywords (add ONLY if honestly supported by the Master Profile): ${reviewAudit.missingKeywords.join(', ')}
- Truthfulness Flags (MUST fix): ${JSON.stringify(reviewAudit.truthfulnessFlags)}
- Critique Items: ${JSON.stringify(reviewAudit.critiqueItems)}
${extraInstructions ? `\nUSER ADDITIONAL GUIDANCE:\n${extraInstructions}` : ''}

Return the updated CV, Cover Letter, and brief tailoringNotes summarizing what was revised.`;

  const parsed = await runStructuredJsonStage<Omit<TailoredPackage, 'revisionCount' | 'generatedAt'>>({
    systemInstruction:
      'You are the Revision Agent. Fix every truthfulness flag strictly, weave in authentic company alignment and ATS terms supported by the master profile, and keep formatting clean for print PDF.',
    prompt,
    fallbackMsg: 'Could not apply reviewer revisions.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        cv: {
          type: Type.OBJECT,
          properties: {
            fullName: { type: Type.STRING },
            headline: { type: Type.STRING },
            contactLine: { type: Type.STRING },
            summary: { type: Type.STRING },
            skills: { type: Type.ARRAY, items: { type: Type.STRING } },
            experiences: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  role: { type: Type.STRING },
                  company: { type: Type.STRING },
                  location: { type: Type.STRING },
                  dates: { type: Type.STRING },
                  bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                required: ['role', 'company', 'location', 'dates', 'bullets'],
              },
            },
            projects: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING },
                  context: { type: Type.STRING },
                  dates: { type: Type.STRING },
                  summary: { type: Type.STRING },
                },
                required: ['name', 'context', 'dates', 'summary'],
              },
            },
            education: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  degree: { type: Type.STRING },
                  institution: { type: Type.STRING },
                  dates: { type: Type.STRING },
                  details: { type: Type.STRING },
                },
                required: ['degree', 'institution', 'dates', 'details'],
              },
            },
          },
          required: [
            'fullName',
            'headline',
            'contactLine',
            'summary',
            'skills',
            'experiences',
            'projects',
            'education',
          ],
        },
        coverLetter: {
          type: Type.OBJECT,
          properties: {
            date: { type: Type.STRING },
            recipientLine: { type: Type.STRING },
            salutation: { type: Type.STRING },
            opening: { type: Type.STRING },
            bodyParagraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
            closing: { type: Type.STRING },
            signOff: { type: Type.STRING },
          },
          required: [
            'date',
            'recipientLine',
            'salutation',
            'opening',
            'bodyParagraphs',
            'closing',
            'signOff',
          ],
        },
        tailoringNotes: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['cv', 'coverLetter', 'tailoringNotes'],
    },
  });

  return {
    ...parsed,
    revisionCount: (tailoredPackage.revisionCount || 0) + 1,
    generatedAt: new Date().toISOString(),
  };
}

// ============================================================================
// STAGE 5: /interview — Role-Specific Interview Prep Pack
// ============================================================================
export async function generateInterviewPrep(
  profile: CandidateProfile,
  job: JobApplication,
  tailoredPackage?: TailoredPackage | null,
  reviewAudit?: ReviewAudit | null
): Promise<InterviewPrep> {
  const prompt = `Build a targeted interview preparation pack for ${profile.fullName || 'the candidate'} interviewing for "${job.title}" at "${job.company}".

CANDIDATE BACKGROUND:
${JSON.stringify(
  {
    headline: profile.headline,
    skills: profile.skills,
    experiences: profile.experiences,
    projects: profile.projects,
  },
  null,
  2
)}

JOB DETAILS:
${JSON.stringify(
  {
    title: job.title,
    company: job.company,
    requirements: job.requirements,
    description: job.description.slice(0, 10000),
  },
  null,
  2
)}

${reviewAudit?.companySummary ? `COMPANY RESEARCH:\n${reviewAudit.companySummary}` : ''}
${tailoredPackage?.cv?.summary ? `TAILORED CV POSITIONING:\n${tailoredPackage.cv.summary}` : ''}

Generate:
- A sharp 2-3 sentence companyBrief for interview day.
- 4-5 key focusAreas the interviewers are most likely testing.
- 9 targeted questions split across "screening" (3), "technical" (3), and "behavioral" (3). For each question, anchor the suggestedAnswerOutline (using STAR framing for behavioral) in an actual role/project from the candidate's profile.
- 5 thoughtful, high-signal questionsToAsk the hiring manager or team.`;

  const parsed = await runStructuredJsonStage<Omit<InterviewPrep, 'practicedIds' | 'generatedAt'>>({
    systemInstruction:
      'You are an executive interview coach. Anchor every answer outline in real verified experiences from the candidate profile.',
    prompt,
    fallbackMsg: 'Could not generate interview preparation pack.',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        companyBrief: { type: Type.STRING },
        focusAreas: { type: Type.ARRAY, items: { type: Type.STRING } },
        questions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              category: { type: Type.STRING },
              question: { type: Type.STRING },
              whyTheyAsk: { type: Type.STRING },
              suggestedAnswerOutline: { type: Type.STRING },
              storyAnchor: { type: Type.STRING },
            },
            required: [
              'id',
              'category',
              'question',
              'whyTheyAsk',
              'suggestedAnswerOutline',
              'storyAnchor',
            ],
          },
        },
        questionsToAsk: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['companyBrief', 'focusAreas', 'questions', 'questionsToAsk'],
    },
  });

  return {
    companyBrief: parsed.companyBrief || '',
    focusAreas: parsed.focusAreas || [],
    questions: (parsed.questions || []).map((q, idx) => ({
      id: q.id || `iq-${idx + 1}`,
      category: (['screening', 'technical', 'behavioral'].includes(q.category)
        ? q.category
        : 'technical') as 'screening' | 'technical' | 'behavioral',
      question: q.question,
      whyTheyAsk: q.whyTheyAsk,
      suggestedAnswerOutline: q.suggestedAnswerOutline,
      storyAnchor: q.storyAnchor,
    })),
    questionsToAsk: parsed.questionsToAsk || [],
    practicedIds: [],
    generatedAt: new Date().toISOString(),
  };
}
