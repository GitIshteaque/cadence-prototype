import * as cheerio from 'cheerio';
import {
  assertSafePublicUrl,
  classifyAndRankCompanyEmails,
  extractContactsFromHtmlOrText,
  fetchPublicPageText,
  isHrEmailAddress,
  type ClassifiedEmailType,
} from './geminiClient.ts';
import type { DiscoveredJobLead, ResearchSource } from '../src/types/cadence.ts';
import { buildCompanyRoleKey, normalizeJobUrlKey } from './discoveryLogService.ts';
import { getSyncedPortalCookiesForScraper } from './browserAgentService.ts';

export interface ScrapedBoardJob {
  title: string;
  company: string;
  location: string;
  workMode: DiscoveredJobLead['workMode'];
  compensation: string;
  plainText: string;
  sourceUrl: string;
  tags: string[];
  boardName: string;
  contactEmail: string;
  contactPhone: string;
}

export interface JsonLdJobExtract {
  title?: string;
  company?: string;
  location?: string;
  workMode?: DiscoveredJobLead['workMode'];
  compensation?: string;
  description?: string;
  contactEmail?: string;
  contactPhone?: string;
}

export type CandidateCareerLevel = 'entry' | 'mid' | 'senior' | 'lead';

export function getScraperStatus() {
  return {
    cheerioEnabled: true,
    jsonLdEnabled: true,
    googleMapsEnabled: true,
    builtInFeeds: [
      'LinkedIn India (Live Public Jobs)',
      'Foundit.in (Monster India Live Jobs)',
      'Naukri.com (India Live Recruiter Portal)',
      'Shine.com (India Recruiter Portal)',
      'Apna.co (Kolkata & India Local Hiring)',
      'Internshala (Kolkata & India WFH)',
      'Kolkata Map Companies (Google Maps + OSM)',
      'RemoteOK',
      'WeWorkRemotely',
      'Remotive',
      'Jobicy',
      'Himalayas',
      'Arbeitnow',
      'The Muse',
    ],
  };
}

export function normalizeLeadExcludeKey(company: string, title: string): string {
  return buildCompanyRoleKey(company, title);
}

export function normalizeUrlExcludeKey(url: string): string {
  return normalizeJobUrlKey(url);
}

export function isExcludedLead(
  excludeSet: Set<string> | undefined,
  company: string,
  title: string,
  sourceUrl?: string
): boolean {
  if (!excludeSet || excludeSet.size === 0) return false;
  const canonicalKey = buildCompanyRoleKey(company, title);
  if (canonicalKey && excludeSet.has(canonicalKey)) return true;
  const legacyKey = `${String(company || '').toLowerCase().replace(/\s+/g, ' ').trim()}::${String(title || '').toLowerCase().replace(/\s+/g, ' ').trim()}`;
  if (excludeSet.has(legacyKey)) return true;
  if (sourceUrl) {
    const normUrl = normalizeJobUrlKey(sourceUrl);
    if (normUrl && excludeSet.has(normUrl)) return true;
  }
  return false;
}

const RESTRICTED_NON_INDIA_LOCATION_PATTERNS = [
  /\b(usa|u\.s\.a\.|u\.s\.|united states|american)\b/i,
  /\b(germany|deutschland|berlin|munich|hamburg|frankfurt)\b/i,
  /\b(uk|u\.k\.|united kingdom|london|england|scotland)\b/i,
  /\b(canada|toronto|vancouver|montreal)\b/i,
  /\b(france|paris|spain|madrid|barcelona|italy|milan|netherlands|amsterdam|poland|sweden|norway|switzerland|austria|belgium|ireland|portugal|czech|romania|ukraine|denmark|finland)\b/i,
  /\b(europe\s*only|eu\s*only|emea\s*only|latam|latin america|north america|south america|americas\s*only|us\s*only|uk\s*only)\b/i,
  /\b(australia|new zealand|sydney|melbourne)\b/i,
  /\b(argentina|brazil|mexico|colombia|chile|peru|philippines|nigeria|kenya|south africa|egypt|israel|turkey|japan|south korea|taiwan|china|hong kong|singapore|malaysia|vietnam|indonesia|thailand|uae|dubai|saudi arabia|qatar)\b/i,
  /\b(est|pst|cst|mst|cet|cest)\s*(?:only|timezone)?\b/i,
];

const INDIA_OR_GLOBAL_LOCATION_PATTERNS = [
  /\b(india|kolkata|calcutta|west bengal|bengaluru|bangalore|mumbai|delhi|ncr|noida|gurgaon|gurugram|hyderabad|pune|chennai)\b/i,
  /\b(worldwide|anywhere|global|international|asia|apac|all countries|work from anywhere)\b/i,
];

export function isIndiaOrWorldwideEligibleRemote(job: { title?: string; location: string; workMode: string; plainText?: string }): boolean {
  const loc = (job.location || '').trim();
  const title = (job.title || '').trim();
  const lowerLoc = loc.toLowerCase();

  // Reject roles whose TITLE explicitly locks to a foreign country (e.g., "| UK |", "US Remote", "Germany")
  if (title && RESTRICTED_NON_INDIA_LOCATION_PATTERNS.some((p) => p.test(title)) && !INDIA_OR_GLOBAL_LOCATION_PATTERNS.some((p) => p.test(title))) {
    return false;
  }

  // Explicit India / Worldwide / Anywhere is always eligible
  if (INDIA_OR_GLOBAL_LOCATION_PATTERNS.some((p) => p.test(loc))) {
    return true;
  }

  // Plain "Remote" with no country restriction is allowed unless description explicitly restricts to US/EU
  if (lowerLoc === 'remote' || lowerLoc === 'unspecified' || lowerLoc === '') {
    const snippet = (job.plainText || '').slice(0, 1200);
    if (/\b(must be located in|us residents only|authorized to work in the us|eu residents only|germany only)\b/i.test(snippet)) {
      return false;
    }
    return job.workMode === 'Remote';
  }

  // Reject roles explicitly tied to foreign countries/regions (e.g., Germany, US only, Europe only)
  if (RESTRICTED_NON_INDIA_LOCATION_PATTERNS.some((p) => p.test(loc))) {
    return false;
  }

  // Only keep international leads if they are genuinely remote
  return job.workMode === 'Remote';
}

export function isSeniorityMismatch(
  jobTitle: string,
  candidateLevel: CandidateCareerLevel,
  extraText?: string
): boolean {
  const title = (jobTitle || '').toLowerCase();
  const extra = (extraText || '').toLowerCase();

  const executiveOrMgmt =
    /\b(chief|cto|ceo|cfo|coo|cpo|vp|vice president|director|head of|avp|svp|evp|principal|distinguished|fellow|gm|general manager)\b/i;
  const seniorManagerOrStaff =
    /\b(senior manager|sr\.?\s*manager|engineering manager|product manager.*senior|staff\b|group\s+manager|manager,?\s+customer\s+success)\b/i;
  const teamLeaderOrManager =
    /\b(team\s*lead(?:er)?|t\.?l\.?|process\s*lead(?:er)?|shift\s*lead(?:er)?|tech\s*lead(?:er)?|floor\s*supervisor|supervisor|superintendent|assistant\s*manager|asst\.?\s*manager|deputy\s*manager|operations\s*manager|branch\s*manager|area\s*manager|sales\s*manager|account\s*manager|project\s*manager|product\s*manager|program\s*manager|marketing\s*manager|hr\s*manager|finance\s*manager|delivery\s*manager|store\s*manager|cluster\s*manager|regional\s*manager|zonal\s*manager|manager|architect|lead(?:er)?)\b/i;
  const seniorPrefix = /\b(senior|sr\.?|iii|iv|level\s*[456]|[4-9]\+?\s*(?:yrs?|years?))\b/i;
  const entryOverqualifiedExp =
    /\b(?:min(?:imum)?\s*(?:of\s*)?)?([3-9]|1\d)\s*\+?\s*(?:[-–to]+\s*\d+\s*)?(?:yrs?|years?)\b|\b2\+\s*(?:yrs?|years?)\b/i;
  const extraSeniorRoleSignals =
    /\b(senior\s+manager|sr\.?\s*manager|engineering\s+manager|director\s+of|head\s+of\s+|vice\s+president|years\s+of\s+management\s+experience|years\s+of\s+leadership\s+experience)\b/i;

  if (candidateLevel === 'entry') {
    if (
      executiveOrMgmt.test(title) ||
      seniorManagerOrStaff.test(title) ||
      teamLeaderOrManager.test(title) ||
      seniorPrefix.test(title) ||
      entryOverqualifiedExp.test(title)
    ) {
      return true;
    }
    if (extra && (entryOverqualifiedExp.test(extra) || extraSeniorRoleSignals.test(extra))) {
      return true;
    }
    return false;
  }

  if (candidateLevel === 'mid') {
    const midOverqualifiedExp = /\b([6-9]|1\d)\s*\+?\s*(?:[-–to]+\s*\d+\s*)?(?:yrs?|years?)\b/i;
    if (
      executiveOrMgmt.test(title) ||
      seniorManagerOrStaff.test(title) ||
      teamLeaderOrManager.test(title) ||
      midOverqualifiedExp.test(title)
    ) {
      return true;
    }
    if (extra && (midOverqualifiedExp.test(extra) || /\b(senior\s+manager|sr\.?\s*manager|director\s+of|vice\s+president)\b/i.test(extra))) {
      return true;
    }
    return false;
  }

  if (candidateLevel === 'senior') {
    if (/\b(chief|cto|ceo|cfo|coo|vp|vice president|svp|evp)\b/i.test(title)) {
      return true;
    }
    return false;
  }

  return false;
}

export function isDomainOrLocationMismatch(params: {
  jobTitle: string;
  jobLocation: string;
  jobSummary?: string;
  candidateContextText: string;
  requestedLocation: string;
}): boolean {
  const title = (params.jobTitle || '').toLowerCase();
  const summary = (params.jobSummary || '').toLowerCase();
  const cand = (params.candidateContextText || '').toLowerCase();
  const reqLoc = (params.requestedLocation || '').toLowerCase();
  const jobLoc = (params.jobLocation || '').toLowerCase();

  // 1. Domain mismatch: block Engineering / Technical / Medical-Equipment / Hardware roles for non-engineering CVs
  const candHasEngineering =
    /\b(engineer|developer|programmer|software|devops|sre|architect|technician|mechanic|firmware|embedded|sdet|qa\s*automation|coding|java|python|c\+\+|react|node\.?js|aws|kubernetes|docker|cath\s*lab|mri|radiology|nurse|medical)\b/i.test(
      cand
    );
  const jobIsEngineeringOrMedicalTech =
    /\b(engineer|developer|programmer|devops|sre|technician|mechanic|firmware|embedded|sdet|cath\s*lab|mri|radiology|x-ray|multi-modality|nurse|pharmacist)\b/i.test(
      title
    );

  if (!candHasEngineering && jobIsEngineeringOrMedicalTech) {
    return true;
  }

  // 2. Strict Kolkata / Pan-India location gate
  if (/\bkolkata\b/i.test(reqLoc)) {
    const isPanIndia = /\b(pan[\s-]*india|all\s+over\s+india|anywhere\s+in\s+india)\b/i.test(
      `${title} ${jobLoc} ${summary.slice(0, 350)}`
    );
    if (isPanIndia) {
      return true;
    }
  }

  return false;
}

const ROLE_QUERY_NOISE_WORDS = new Set([
  'seeking',
  'looking',
  'for',
  'experienced',
  'passionate',
  'dedicated',
  'skilled',
  'motivated',
  'professional',
  'graduate',
  'fresher',
  'bcom',
  'b.com',
  'ba',
  'b.a',
  'bsc',
  'b.sc',
  'btech',
  'b.tech',
  'mba',
  'bba',
  'mca',
  'bca',
  'with',
  'and',
  'the',
  'in',
  'of',
  'at',
  'to',
  'from',
  'job',
  'jobs',
  'role',
  'roles',
  'position',
  'opportunity',
  'opportunities',
  'immediate',
  'joiner',
]);

function sanitizeSingleRoleQuery(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^\w\s+#.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const words = cleaned
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !ROLE_QUERY_NOISE_WORDS.has(w.toLowerCase()));
  return words.slice(0, 4).join(' ').trim();
}

const CV_SKILL_TO_ALTERNATIVE_ROLES: Array<{ pattern: RegExp; roles: string[] }> = [
  {
    pattern: /\b(customer\s*support|customer\s*service|customer\s*care|bpo|voice\s*process|chat\s*support|inbound|outbound|call\s*center|helpdesk|ticketing|zendesk|freshdesk|client\s*support)\b/i,
    roles: ['Customer Support Executive', 'Customer Service Associate', 'Client Support Executive', 'Process Associate'],
  },
  {
    pattern: /\b(back\s*office|data\s*entry|mis\b|ms\s*excel|excel|spreadsheet|documentation|record\s*keeping|typing|clerical|office\s*admin|administration)\b/i,
    roles: ['Back Office Executive', 'MIS Executive', 'Data Entry Executive', 'Operations Executive'],
  },
  {
    pattern: /\b(crm|client\s*relation|client\s*servicing|relationship|account\s*coordinat|onboarding|retention|customer\s*success)\b/i,
    roles: ['Client Servicing Executive', 'CRM Executive', 'Customer Success Associate', 'Relationship Executive'],
  },
  {
    pattern: /\b(sales|business\s*development|bde\b|bda\b|inside\s*sales|telesales|telecaller|lead\s*generation|cold\s*calling|field\s*sales|b2b\s*sales|b2c\s*sales)\b/i,
    roles: ['Inside Sales Executive', 'Business Development Executive', 'Sales Executive', 'Telecalling Executive'],
  },
  {
    pattern: /\b(digital\s*marketing|seo\b|sem\b|social\s*media|google\s*ads|meta\s*ads|facebook\s*ads|performance\s*marketing|email\s*marketing|campaign)\b/i,
    roles: ['Digital Marketing Executive', 'Social Media Executive', 'SEO Executive', 'Marketing Executive'],
  },
  {
    pattern: /\b(content\s*writ|copywrit|blog|editorial|proofread|journalis|script\s*writ)\b/i,
    roles: ['Content Writer', 'Copywriter', 'Content Executive'],
  },
  {
    pattern: /\b(hr\b|human\s*resource|recruit|talent\s*acquisition|sourcing|payroll|interview\s*coordinat|onboarding|employee\s*relation)\b/i,
    roles: ['HR Executive', 'Talent Acquisition Executive', 'HR Recruiter', 'HR Coordinator'],
  },
  {
    pattern: /\b(account|tally|gst\b|tds\b|billing|invoic|bookkeep|audit|finance|taxation|reconciliation|journal\s*entry)\b/i,
    roles: ['Accounts Executive', 'Billing Executive', 'Finance Executive', 'Accountant'],
  },
  {
    pattern: /\b(frontend|front[\s-]?end|react|next\.?js|vue|angular|tailwind|html|css|javascript|typescript|ui\s*dev)\b/i,
    roles: ['Frontend Developer', 'React Developer', 'Web Developer', 'UI Developer'],
  },
  {
    pattern: /\b(full[\s-]?stack|backend|back[\s-]?end|node\.?js|express|python|django|flask|java|spring|php|laravel|software\s*dev|software\s*eng|mern|mongodb|postgresql)\b/i,
    roles: ['Software Developer', 'Full Stack Developer', 'Backend Developer', 'Web Developer'],
  },
  {
    pattern: /\b(data\s*analy|sql\b|power\s*bi|tableau|business\s*analy|reporting|pandas|statistics|data\s*science)\b/i,
    roles: ['Data Analyst', 'Business Analyst', 'MIS Analyst', 'Reporting Analyst'],
  },
  {
    pattern: /\b(graphic\s*design|ui\s*\/?\s*ux|figma|photoshop|illustrator|canva|coreldraw|video\s*edit|premiere|after\s*effects)\b/i,
    roles: ['Graphic Designer', 'UI UX Designer', 'Visual Designer', 'Video Editor'],
  },
  {
    pattern: /\b(operations|logistics|supply\s*chain|dispatch|inventory|warehouse|procurement|coordinator|vendor)\b/i,
    roles: ['Operations Executive', 'Logistics Coordinator', 'Operations Associate', 'Supply Chain Executive'],
  },
  {
    pattern: /\b(qa\b|testing|selenium|manual\s*testing|automation\s*testing|cypress|playwright|bug\s*tracking)\b/i,
    roles: ['QA Engineer', 'Software Tester', 'Quality Analyst'],
  },
  {
    pattern: /\b(banking|insurance|loan|credit|kyc\b|wealth|casa\b|financial\s*advisor)\b/i,
    roles: ['Relationship Executive', 'Banking Operations Executive', 'Finance Associate'],
  },
  {
    pattern: /\b(hospitality|front\s*desk|reception|travel|hotel|aviation|cabin\s*crew|guest\s*relation)\b/i,
    roles: ['Front Desk Executive', 'Guest Relations Executive', 'Travel Coordinator'],
  },
  {
    pattern: /\b(medical\s*billing|healthcare|pharma|clinical|us\s*healthcare|rcm\b|ar\s*caller)\b/i,
    roles: ['Medical Billing Executive', 'Healthcare Support Executive', 'AR Caller'],
  },
  {
    pattern: /\b(android|ios\b|flutter|react\s*native|swift|kotlin|mobile\s*app)\b/i,
    roles: ['Mobile App Developer', 'Flutter Developer', 'Android Developer'],
  },
  {
    pattern: /\b(technical\s*support|it\s*support|desktop\s*support|network|hardware|system\s*admin|service\s*desk|l1\s*support)\b/i,
    roles: ['Technical Support Executive', 'IT Support Engineer', 'Desktop Support Engineer'],
  },
];

/**
 * Zero-quota deterministic CV alternative search query engine.
 * Splits multi-clause headlines (e.g. "Back Office / Data Entry / MIS Executive")
 * and maps CV skills + experience roles into clean, high-yield Indian portal job titles
 * strictly aligned to the candidate's career level.
 */
export function deriveCvAlternativeSearchQueries(params: {
  roleQuery: string;
  keywords?: string;
  cvSkills?: string[];
  targetRoles?: string[];
  recentTitles?: string[];
  careerLevel: CandidateCareerLevel;
}): { primaryQuery: string; alternatives: string[]; allQueries: string[] } {
  const candidates: string[] = [];
  const seen = new Set<string>();

  const pushClean = (raw: string) => {
    const cleaned = sanitizeSingleRoleQuery(raw);
    if (!cleaned || cleaned.length < 3) return;
    if (isSeniorityMismatch(cleaned, params.careerLevel)) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(cleaned);
  };

  // 1. Split explicit roleQuery on separators (/, |, ,, ;, &, -, " and ")
  const rawRole = String(params.roleQuery || '').trim();
  const roleParts = rawRole
    .split(/\s*(?:\/|\||,|;|&|\band\b|\s-\s)\s*/i)
    .map((p) => p.trim())
    .filter((p) => p.length >= 3);

  if (roleParts.length === 1) {
    pushClean(roleParts[0]);
  } else if (roleParts.length > 1) {
    for (const part of roleParts) {
      pushClean(part);
    }
  } else if (rawRole) {
    pushClean(rawRole);
  }

  // 2. Include user's configured targetRoles & recent CV job titles
  for (const tr of params.targetRoles || []) {
    for (const part of String(tr || '').split(/\s*(?:\/|\||,|;)\s*/)) {
      pushClean(part);
    }
  }
  for (const rt of params.recentTitles || []) {
    pushClean(rt);
  }

  // 3. Map CV skills + keywords + roleQuery to proven Indian job portal alternative titles
  const skillHaystack = [
    rawRole,
    params.keywords || '',
    ...(params.cvSkills || []),
    ...(params.recentTitles || []),
  ]
    .join(' , ')
    .toLowerCase();

  for (const rule of CV_SKILL_TO_ALTERNATIVE_ROLES) {
    if (rule.pattern.test(skillHaystack)) {
      for (const altRole of rule.roles) {
        pushClean(altRole);
      }
    }
    if (candidates.length >= 8) break;
  }

  // Fallback if everything was stripped
  if (candidates.length === 0) {
    const fallback = sanitizeSingleRoleQuery(rawRole) || 'Operations Executive';
    candidates.push(fallback);
  }

  const primaryQuery = candidates[0];
  const alternatives = candidates.slice(1, 6);
  return {
    primaryQuery,
    alternatives,
    allQueries: [primaryQuery, ...alternatives],
  };
}

function extractCompanyAddressFromHtml(html: string): string {
  if (!html) return '';
  try {
    const $ = cheerio.load(html);
    // 1. JSON-LD Organization/LocalBusiness PostalAddress
    let jsonAddress = '';
    $('script[type="application/ld+json"]').each((_, el) => {
      if (jsonAddress) return;
      try {
        const parsed = JSON.parse($(el).text() || '{}');
        const nodes = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.['@graph']) ? parsed['@graph'] : [parsed];
        for (const node of nodes) {
          const addr = node?.address;
          if (!addr) continue;
          if (typeof addr === 'string' && addr.trim().length >= 12) {
            jsonAddress = addr.trim();
            return;
          }
          if (typeof addr === 'object') {
            const parts = [
              addr.streetAddress,
              addr.addressLocality,
              addr.addressRegion,
              addr.postalCode,
              addr.addressCountry,
            ]
              .map((p) => (typeof p === 'string' ? p.trim() : ''))
              .filter(Boolean);
            if (parts.length >= 2) {
              jsonAddress = parts.join(', ');
              return;
            }
          }
        }
      } catch {
        // ignore invalid JSON-LD
      }
    });
    if (jsonAddress) return jsonAddress.slice(0, 220);

    // 2. Semantic <address> tag
    const addrTag = $('address').first().text().replace(/\s+/g, ' ').trim();
    if (addrTag.length >= 12 && addrTag.length <= 260) {
      return addrTag.slice(0, 220);
    }
  } catch {
    // ignore parse errors
  }
  return '';
}

/**
 * Browser-Use inspired targeted website HR & contact crawler:
 * Visits the company's homepage, prioritizes Careers / HR / Jobs / Recruitment / Contact links
 * using Cheerio, ALWAYS crawls HR/Careers pages until a verified HR email is found (never stopping
 * early at info@), extracts the company office address, and ranks all emails by company-domain + HR match.
 */
export async function crawlCompanyWebsiteForContacts(
  websiteUrl: string,
  timeoutMs = 5000,
  companyName = ''
): Promise<{
  emails: string[];
  bestEmail: string;
  emailType: ClassifiedEmailType;
  phones: string[];
  companyAddress: string;
  visitedUrls: string[];
}> {
  const emailSet = new Set<string>();
  const phoneSet = new Set<string>();
  const visitedUrls: string[] = [];
  let companyAddress = '';

  let safeHomeUrl: string;
  try {
    safeHomeUrl = assertSafePublicUrl(websiteUrl);
  } catch {
    return { emails: [], bestEmail: '', emailType: 'none', phones: [], companyAddress: '', visitedUrls: [] };
  }

  let origin: string;
  try {
    origin = new URL(safeHomeUrl).origin;
  } catch {
    return { emails: [], bestEmail: '', emailType: 'none', phones: [], companyAddress: '', visitedUrls: [] };
  }

  const hrCandidateRoutes = [
    `${origin}/careers`,
    `${origin}/career`,
    `${origin}/jobs`,
    `${origin}/join-us`,
    `${origin}/work-with-us`,
  ];
  const contactCandidateRoutes = [
    `${origin}/contact-us`,
    `${origin}/contact`,
    `${origin}/about-us`,
  ];

  const discoveredHrLinks: string[] = [];
  const discoveredContactLinks: string[] = [];

  // Step 1: Fetch the landing page first and inspect real anchor hrefs with Cheerio
  try {
    const home = await fetchPublicPageText(safeHomeUrl, timeoutMs);
    visitedUrls.push(home.finalUrl);
    home.emails.forEach((e) => emailSet.add(e));
    home.phones.forEach((p) => phoneSet.add(p));

    if (home.rawHtml) {
      companyAddress = extractCompanyAddressFromHtml(home.rawHtml);
      const $ = cheerio.load(home.rawHtml);
      $('a[href]').each((_idx, el) => {
        const href = ($(el).attr('href') || '').trim();
        const linkText = $(el).text().toLowerCase();
        if (!href) return;
        if (href.toLowerCase().startsWith('mailto:') || href.toLowerCase().startsWith('tel:')) return;
        const isHrLink =
          /(career|job|hiring|recruit|join-us|work-with-us|opening|vacanc|talent|hr\b)/i.test(href) ||
          /(career|job|hiring|recruit|join us|work with us|openings|vacancies)/i.test(linkText);
        const isContactLink =
          /(contact|about|team|reach|connect|office|location)/i.test(href) ||
          /(contact|about us|reach us|get in touch|our office)/i.test(linkText);
        if (!isHrLink && !isContactLink) return;
        try {
          const abs = new URL(href, home.finalUrl);
          if (abs.origin === origin && (abs.protocol === 'http:' || abs.protocol === 'https:')) {
            if (isHrLink) discoveredHrLinks.push(abs.toString());
            else discoveredContactLinks.push(abs.toString());
          }
        } catch {
          // ignore malformed href
        }
      });
    }
  } catch {
    // Still try standard /careers & /contact routes if homepage timed out
  }

  // Step 2: ALWAYS crawl Careers / HR / Contact pages unless we already found a verified HR email AND phone
  const alreadyHasHrEmail = Array.from(emailSet).some((e) => isHrEmailAddress(e));
  if (!alreadyHasHrEmail || phoneSet.size === 0 || !companyAddress) {
    const prioritizedSubpages = Array.from(
      new Set([
        ...discoveredHrLinks.slice(0, 3),
        ...discoveredContactLinks.slice(0, 2),
        ...hrCandidateRoutes.slice(0, 3),
        ...contactCandidateRoutes.slice(0, 2),
      ])
    )
      .filter((u) => !visitedUrls.includes(u))
      .slice(0, 5);

    const results = await Promise.allSettled(prioritizedSubpages.map((u) => fetchPublicPageText(u, timeoutMs)));
    for (const res of results) {
      if (res.status === 'fulfilled') {
        visitedUrls.push(res.value.finalUrl);
        res.value.emails.forEach((e) => emailSet.add(e));
        res.value.phones.forEach((p) => phoneSet.add(p));
        if (!companyAddress && res.value.rawHtml) {
          companyAddress = extractCompanyAddressFromHtml(res.value.rawHtml);
        }
      }
    }
  }

  // Classify & rank all found emails strictly against this company's domain + HR priority
  const classified = classifyAndRankCompanyEmails({
    emails: Array.from(emailSet),
    companyName,
    companyWebsiteUrl: origin,
    scrapedFromOfficialWebsite: true,
  });

  const rankedPhones = extractContactsFromHtmlOrText({
    text: Array.from(phoneSet).join(' '),
  }).phones;

  return {
    emails: classified.allVerifiedEmails.map((e) => e.email),
    bestEmail: classified.bestEmail,
    emailType: classified.emailType,
    phones: rankedPhones.length > 0 ? rankedPhones : Array.from(phoneSet).slice(0, 6),
    companyAddress,
    visitedUrls,
  };
}

export function htmlToCleanText(html: string): string {
  if (!html) return '';
  try {
    const $ = cheerio.load(html);
    $('script, style, noscript, iframe, svg').remove();
    return $.root()
      .text()
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } catch {
    return html
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
}

export function extractJsonLdJobPosting(rawHtml: string): JsonLdJobExtract | null {
  if (!rawHtml) return null;
  try {
    const $ = cheerio.load(rawHtml);
    const scripts = $('script[type="application/ld+json"]');
    for (let i = 0; i < scripts.length; i++) {
      const content = $(scripts[i]).text().trim();
      if (!content) continue;
      try {
        const parsed = JSON.parse(content) as unknown;
        const nodes: Array<Record<string, unknown>> = [];
        if (Array.isArray(parsed)) {
          nodes.push(...(parsed.filter((x) => x && typeof x === 'object') as Array<Record<string, unknown>>));
        } else if (parsed && typeof parsed === 'object') {
          const obj = parsed as Record<string, unknown>;
          if (Array.isArray(obj['@graph'])) {
            nodes.push(
              ...(obj['@graph'].filter((x) => x && typeof x === 'object') as Array<Record<string, unknown>>)
            );
          } else {
            nodes.push(obj);
          }
        }

        const jobNode = nodes.find((n) => {
          const t = n['@type'];
          return t === 'JobPosting' || (Array.isArray(t) && t.includes('JobPosting'));
        });

        if (!jobNode) continue;

        const org = jobNode.hiringOrganization as Record<string, unknown> | undefined;
        const jobLoc = jobNode.jobLocation as Record<string, unknown> | Array<Record<string, unknown>> | undefined;
        const locObj = Array.isArray(jobLoc) ? jobLoc[0] : jobLoc;
        const addr = locObj?.address as Record<string, unknown> | undefined;
        const locParts = [addr?.addressLocality, addr?.addressRegion, addr?.addressCountry]
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0);

        const baseSalary = jobNode.baseSalary as Record<string, unknown> | undefined;
        const salaryVal = baseSalary?.value as Record<string, unknown> | undefined;
        let compensation = '';
        if (salaryVal?.minValue || salaryVal?.maxValue) {
          const cur = String(baseSalary?.currency || '');
          const min = salaryVal?.minValue ? String(salaryVal.minValue) : '';
          const max = salaryVal?.maxValue ? String(salaryVal.maxValue) : '';
          compensation = [cur, min && max ? `${min}–${max}` : min || max].filter(Boolean).join(' ');
        }

        const telecommute = String(jobNode.jobLocationType || '').toLowerCase().includes('telecommute');
        const rawDesc = typeof jobNode.description === 'string' ? htmlToCleanText(jobNode.description) : '';
        const contactCheck = extractContactsFromHtmlOrText({
          text: [
            String(org?.email || ''),
            String(org?.telephone || ''),
            String((jobNode.applicationContact as Record<string, unknown> | undefined)?.email || ''),
            String((jobNode.applicationContact as Record<string, unknown> | undefined)?.telephone || ''),
            rawDesc,
          ].join(' '),
        });

        return {
          title: typeof jobNode.title === 'string' ? jobNode.title.trim().slice(0, 240) : undefined,
          company: typeof org?.name === 'string' ? org.name.trim().slice(0, 180) : undefined,
          location: locParts.length ? locParts.join(', ').slice(0, 180) : telecommute ? 'Remote' : undefined,
          workMode: telecommute ? 'Remote' : undefined,
          compensation: compensation ? compensation.slice(0, 160) : undefined,
          description: rawDesc ? rawDesc.slice(0, 28000) : undefined,
          contactEmail: contactCheck.emails[0] || undefined,
          contactPhone: contactCheck.phones[0] || undefined,
        };
      } catch {
        // Skip malformed JSON-LD blocks
      }
    }
  } catch {
    return null;
  }
  return null;
}

// 1. Remotive Public Feed
async function fetchRemotiveJobs(query: string): Promise<ScrapedBoardJob[]> {
  const url = `https://remotive.com/api/remote-jobs?search=${encodeURIComponent(query)}&limit=25`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'AICareerConsultancy/1.0' },
    signal: AbortSignal.timeout(7500),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    jobs?: Array<{
      title?: string;
      company_name?: string;
      candidate_required_location?: string;
      salary?: string;
      description?: string;
      url?: string;
      tags?: string[];
    }>;
  };
  if (!Array.isArray(data.jobs)) return [];

  return data.jobs
    .filter((j) => j.title && j.url && (j.url.startsWith('http://') || j.url.startsWith('https://')))
    .map((j) => {
      const rawHtml = String(j.description || '');
      const plainText = htmlToCleanText(rawHtml);
      const contacts = extractContactsFromHtmlOrText({ html: rawHtml, text: plainText });
      return {
        title: String(j.title || '').slice(0, 240),
        company: String(j.company_name || 'Unknown Company').slice(0, 180),
        location: String(j.candidate_required_location || 'Worldwide (Remote)').slice(0, 180),
        workMode: 'Remote' as const,
        compensation: String(j.salary || '').trim().slice(0, 160) || 'Not disclosed',
        plainText,
        sourceUrl: String(j.url || '').slice(0, 1000),
        tags: Array.isArray(j.tags) ? j.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 10) : [],
        boardName: 'Remotive',
        contactEmail: contacts.emails[0] || '',
        contactPhone: contacts.phones[0] || '',
      };
    });
}

// 2. Arbeitnow Public Feed
async function fetchArbeitnowJobs(): Promise<ScrapedBoardJob[]> {
  const res = await fetch('https://www.arbeitnow.com/api/job-board-api', {
    headers: { Accept: 'application/json', 'User-Agent': 'AICareerConsultancy/1.0' },
    signal: AbortSignal.timeout(7500),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    data?: Array<{
      title?: string;
      company_name?: string;
      location?: string;
      remote?: boolean;
      description?: string;
      url?: string;
      tags?: string[];
    }>;
  };
  if (!Array.isArray(data.data)) return [];

  return data.data
    .filter((j) => j.title && j.url && (j.url.startsWith('http://') || j.url.startsWith('https://')))
    .map((j) => {
      const rawHtml = String(j.description || '');
      const plainText = htmlToCleanText(rawHtml);
      const contacts = extractContactsFromHtmlOrText({ html: rawHtml, text: plainText });
      return {
        title: String(j.title || '').slice(0, 240),
        company: String(j.company_name || 'Unknown Company').slice(0, 180),
        location: String(j.location || 'Unspecified').slice(0, 180),
        workMode: (j.remote ? 'Remote' : 'Unspecified') as DiscoveredJobLead['workMode'],
        compensation: 'Not disclosed',
        plainText,
        sourceUrl: String(j.url || '').slice(0, 1000),
        tags: Array.isArray(j.tags) ? j.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 10) : [],
        boardName: 'Arbeitnow',
        contactEmail: contacts.emails[0] || '',
        contactPhone: contacts.phones[0] || '',
      };
    });
}

// 3. Jobicy Open Remote Jobs API (top-rated public feed with salary metadata)
async function fetchJobicyJobs(query: string): Promise<ScrapedBoardJob[]> {
  const tag = query.trim().split(/\s+/)[0] || '';
  const url = tag
    ? `https://jobicy.com/api/v2/remote-jobs?count=20&tag=${encodeURIComponent(tag)}`
    : 'https://jobicy.com/api/v2/remote-jobs?count=20';
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'AICareerConsultancy/1.0' },
    signal: AbortSignal.timeout(7500),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    jobs?: Array<{
      jobTitle?: string;
      companyName?: string;
      jobGeo?: string;
      annualSalaryMin?: string | number;
      annualSalaryMax?: string | number;
      salaryCurrency?: string;
      jobExcerpt?: string;
      jobDescription?: string;
      url?: string;
      jobIndustry?: string[];
    }>;
  };
  if (!Array.isArray(data.jobs)) return [];

  return data.jobs
    .filter((j) => j.jobTitle && j.url && (j.url.startsWith('http://') || j.url.startsWith('https://')))
    .map((j) => {
      const rawHtml = String(j.jobDescription || j.jobExcerpt || '');
      const plainText = htmlToCleanText(rawHtml);
      const contacts = extractContactsFromHtmlOrText({ html: rawHtml, text: plainText });
      const salaryStr =
        j.annualSalaryMin || j.annualSalaryMax
          ? `${j.salaryCurrency || 'USD'} ${j.annualSalaryMin || ''}${j.annualSalaryMin && j.annualSalaryMax ? '–' : ''}${j.annualSalaryMax || ''}`.trim()
          : 'Not disclosed';

      return {
        title: String(j.jobTitle || '').slice(0, 240),
        company: String(j.companyName || 'Unknown Company').slice(0, 180),
        location: String(j.jobGeo || 'Remote').slice(0, 180),
        workMode: 'Remote' as const,
        compensation: salaryStr.slice(0, 160),
        plainText,
        sourceUrl: String(j.url || '').slice(0, 1000),
        tags: Array.isArray(j.jobIndustry) ? j.jobIndustry.map(String).slice(0, 8) : [],
        boardName: 'Jobicy',
        contactEmail: contacts.emails[0] || '',
        contactPhone: contacts.phones[0] || '',
      };
    });
}

// 4. Himalayas Public Tech Jobs API
async function fetchHimalayasJobs(): Promise<ScrapedBoardJob[]> {
  const res = await fetch('https://himalayas.app/jobs/api?limit=25', {
    headers: { Accept: 'application/json', 'User-Agent': 'AICareerConsultancy/1.0' },
    signal: AbortSignal.timeout(7500),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    jobs?: Array<{
      title?: string;
      companyName?: string;
      locationRestrictions?: string[];
      minSalary?: number | null;
      maxSalary?: number | null;
      currency?: string | null;
      excerpt?: string;
      description?: string;
      applicationLink?: string;
      guid?: string;
      categories?: string[];
    }>;
  };
  if (!Array.isArray(data.jobs)) return [];

  return data.jobs
    .filter((j) => j.title && (j.applicationLink || j.guid))
    .map((j) => {
      const link = String(j.applicationLink || j.guid || '');
      const rawHtml = String(j.description || j.excerpt || '');
      const plainText = htmlToCleanText(rawHtml);
      const contacts = extractContactsFromHtmlOrText({ html: rawHtml, text: plainText });
      const salaryStr =
        j.minSalary || j.maxSalary
          ? `${j.currency || 'USD'} ${j.minSalary || ''}${j.minSalary && j.maxSalary ? '–' : ''}${j.maxSalary || ''}`.trim()
          : 'Not disclosed';

      return {
        title: String(j.title || '').slice(0, 240),
        company: String(j.companyName || 'Unknown Company').slice(0, 180),
        location:
          Array.isArray(j.locationRestrictions) && j.locationRestrictions.length > 0
            ? j.locationRestrictions.join(', ').slice(0, 180)
            : 'Worldwide (Remote)',
        workMode: 'Remote' as const,
        compensation: salaryStr.slice(0, 160),
        plainText,
        sourceUrl: link.startsWith('http') ? link.slice(0, 1000) : '',
        tags: Array.isArray(j.categories) ? j.categories.map(String).slice(0, 8) : [],
        boardName: 'Himalayas',
        contactEmail: contacts.emails[0] || '',
        contactPhone: contacts.phones[0] || '',
      };
    })
    .filter((j) => Boolean(j.sourceUrl));
}

// 5. The Muse Public Company Jobs API
async function fetchTheMuseJobs(location: string): Promise<ScrapedBoardJob[]> {
  const params = new URLSearchParams({ page: '1' });
  if (location.trim() && location.toLowerCase() !== 'remote') {
    params.set('location', location.trim());
  }
  const res = await fetch(`https://www.themuse.com/api/public/jobs?${params.toString()}`, {
    headers: { Accept: 'application/json', 'User-Agent': 'AICareerConsultancy/1.0' },
    signal: AbortSignal.timeout(7500),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    results?: Array<{
      name?: string;
      company?: { name?: string };
      locations?: Array<{ name?: string }>;
      contents?: string;
      refs?: { landing_page?: string };
      categories?: Array<{ name?: string }>;
    }>;
  };
  if (!Array.isArray(data.results)) return [];

  return data.results
    .filter((j) => j.name && j.refs?.landing_page)
    .map((j) => {
      const rawHtml = String(j.contents || '');
      const plainText = htmlToCleanText(rawHtml);
      const contacts = extractContactsFromHtmlOrText({ html: rawHtml, text: plainText });
      const loc =
        Array.isArray(j.locations) && j.locations.length > 0
          ? j.locations.map((l) => l.name).filter(Boolean).join(', ')
          : 'See listing';
      const isRemote = loc.toLowerCase().includes('remote') || loc.toLowerCase().includes('flexible');

      return {
        title: String(j.name || '').slice(0, 240),
        company: String(j.company?.name || 'Unknown Company').slice(0, 180),
        location: loc.slice(0, 180),
        workMode: (isRemote ? 'Remote' : 'Unspecified') as DiscoveredJobLead['workMode'],
        compensation: 'Not disclosed',
        plainText,
        sourceUrl: String(j.refs?.landing_page || '').slice(0, 1000),
        tags: Array.isArray(j.categories)
          ? j.categories.map((c) => String(c.name || '')).filter(Boolean).slice(0, 8)
          : [],
        boardName: 'The Muse',
        contactEmail: contacts.emails[0] || '',
        contactPhone: contacts.phones[0] || '',
      };
    });
}

// 6. Greenhouse & Lever Public ATS Board Scrapers (for Custom Career URLs)
async function scrapeCustomPortalUrl(
  url: string,
  roleQuery: string,
  fallbackLocation: string,
  roleTokens: string[]
): Promise<ScrapedBoardJob[]> {
  const safe = assertSafePublicUrl(url);
  const parsed = new URL(safe);
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');

  // Greenhouse board API (e.g. https://boards.greenhouse.io/stripe or job-boards.greenhouse.io/stripe)
  if (host === 'boards.greenhouse.io' || host === 'job-boards.greenhouse.io') {
    const slug = parsed.pathname.split('/').filter(Boolean)[0];
    if (slug && /^[a-zA-Z0-9_-]+$/.test(slug)) {
      const res = await fetch(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(7500),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          jobs?: Array<{
            title?: string;
            location?: { name?: string };
            absolute_url?: string;
            content?: string;
            departments?: Array<{ name?: string }>;
          }>;
        };
        if (Array.isArray(data.jobs)) {
          return data.jobs.slice(0, 40).map((j) => {
            const rawHtml = String(j.content || '');
            const plainText = htmlToCleanText(rawHtml);
            const contacts = extractContactsFromHtmlOrText({ html: rawHtml, text: plainText });
            const loc = String(j.location?.name || fallbackLocation || 'See listing');
            return {
              title: String(j.title || '').slice(0, 240),
              company: slug.charAt(0).toUpperCase() + slug.slice(1),
              location: loc.slice(0, 180),
              workMode: loc.toLowerCase().includes('remote') ? 'Remote' : 'Unspecified',
              compensation: 'Not disclosed',
              plainText,
              sourceUrl: String(j.absolute_url || safe).slice(0, 1000),
              tags: Array.isArray(j.departments) ? j.departments.map((d) => String(d.name || '')).filter(Boolean) : [],
              boardName: `Greenhouse (${slug})`,
              contactEmail: contacts.emails[0] || '',
              contactPhone: contacts.phones[0] || '',
            };
          });
        }
      }
    }
  }

  // Lever board API (e.g. https://jobs.lever.co/openai)
  if (host === 'jobs.lever.co') {
    const slug = parsed.pathname.split('/').filter(Boolean)[0];
    if (slug && /^[a-zA-Z0-9_-]+$/.test(slug)) {
      const res = await fetch(`https://api.lever.co/v0/postings/${slug}?mode=json`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(7500),
      });
      if (res.ok) {
        const postings = (await res.json()) as Array<{
          text?: string;
          categories?: { location?: string; team?: string; commitment?: string };
          workplaceType?: string;
          descriptionPlain?: string;
          hostedUrl?: string;
        }>;
        if (Array.isArray(postings)) {
          return postings.slice(0, 40).map((j) => {
            const plainText = String(j.descriptionPlain || '');
            const contacts = extractContactsFromHtmlOrText({ text: plainText });
            const wp = String(j.workplaceType || '').toLowerCase();
            return {
              title: String(j.text || '').slice(0, 240),
              company: slug.charAt(0).toUpperCase() + slug.slice(1),
              location: String(j.categories?.location || fallbackLocation || 'See listing').slice(0, 180),
              workMode: wp === 'remote' ? 'Remote' : wp === 'hybrid' ? 'Hybrid' : wp === 'onsite' ? 'Onsite' : 'Unspecified',
              compensation: 'Not disclosed',
              plainText,
              sourceUrl: String(j.hostedUrl || safe).slice(0, 1000),
              tags: [j.categories?.team, j.categories?.commitment].filter((x): x is string => Boolean(x)),
              boardName: `Lever (${slug})`,
              contactEmail: contacts.emails[0] || '',
              contactPhone: contacts.phones[0] || '',
            };
          });
        }
      }
    }
  }

  // Generic public company career page fallback
  const page = await fetchPublicPageText(safe, 7000);
  if (page.text.length < 120) return [];
  return [
    {
      title: `${roleQuery} — ${host} Portal Lead`,
      company: host,
      location: fallbackLocation || 'See listing',
      workMode: 'Unspecified',
      compensation: 'Not disclosed',
      plainText: page.text.slice(0, 4000),
      sourceUrl: page.finalUrl,
      tags: roleTokens.slice(0, 5),
      boardName: host,
      contactEmail: page.emails[0] || '',
      contactPhone: page.phones[0] || '',
    },
  ];
}

const COMPANY_STOP_SUFFIXES = new Set([
  'private',
  'pvt',
  'ltd',
  'limited',
  'llp',
  'llc',
  'inc',
  'corp',
  'corporation',
  'company',
  'co',
  'india',
  'kolkata',
  'group',
  'enterprises',
  'enterprise',
  'holding',
  'holdings',
]);

function buildCandidateDomainsForCompany(companyName: string): string[] {
  const cleaned = (companyName || '')
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return [];

  const allWords = cleaned.split(' ').filter(Boolean);
  const coreWords = allWords.filter((w) => !COMPANY_STOP_SUFFIXES.has(w));
  const words = coreWords.length > 0 ? coreWords : allWords;
  if (words.length === 0) return [];

  const slugs = new Set<string>();
  const joined = words.join('');
  if (joined.length >= 3 && joined.length <= 36) slugs.add(joined);
  const businessDescriptors = new Set([
    'consulting',
    'consultancy',
    'consultants',
    'solutions',
    'services',
    'technologies',
    'technology',
    'infotech',
    'staffing',
    'manpower',
    'placement',
    'placements',
    'global',
    'systems',
  ]);
  const brandOnlyWords = words.filter((w) => !businessDescriptors.has(w));
  if (brandOnlyWords.length > 0) {
    const brandJoined = brandOnlyWords.join('');
    if (brandJoined.length >= 3 && brandJoined.length <= 32) {
      slugs.add(brandJoined);
    }
  }
  if (words.length >= 2) {
    const firstTwo = `${words[0]}${words[1]}`;
    const hyphenTwo = `${words[0]}-${words[1]}`;
    if (firstTwo.length >= 3 && firstTwo.length <= 32) slugs.add(firstTwo);
    if (hyphenTwo.length >= 4 && hyphenTwo.length <= 32) slugs.add(hyphenTwo);
  }
  if (words[0].length >= 4) {
    slugs.add(words[0]);
  }

  const urls: string[] = [];
  for (const slug of Array.from(slugs).slice(0, 4)) {
    urls.push(`https://${slug}.com`);
    urls.push(`https://${slug}.in`);
    urls.push(`https://${slug}.co.in`);
  }
  if (words[0] && words[0].length >= 4) {
    urls.push(`https://${words[0]}.io`);
    urls.push(`https://${words[0]}.org`);
  }
  return Array.from(new Set(urls)).slice(0, 12);
}

/**
 * Zero-quota official domain resolver + website HR/contact crawler:
 * Probes likely official .com / .in / .co.in / .io domains for a company name,
 * verifies the homepage mentions the company's primary brand token, and
 * crawls its Careers / HR / Contact pages for verified company HR emails, phones, and office address.
 */
export async function resolveCompanyDomainAndCrawl(
  companyName: string,
  timeoutMs = 3500
): Promise<{
  websiteUrl: string;
  companyAddress: string;
  bestEmail: string;
  emailType: ClassifiedEmailType;
  emails: string[];
  phones: string[];
}> {
  const candidates = buildCandidateDomainsForCompany(companyName);
  if (candidates.length === 0) {
    return { websiteUrl: '', companyAddress: '', bestEmail: '', emailType: 'none', emails: [], phones: [] };
  }

  const brandTokens = companyName
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !COMPANY_STOP_SUFFIXES.has(w));

  const primaryBrand = brandTokens[0] || '';

  const checks = await Promise.all(
    candidates.map(async (url) => {
      try {
        const page = await fetchPublicPageText(url, timeoutMs);
        if (!page.text || page.text.length < 80) return null;
        const lowerText = page.text.slice(0, 4000).toLowerCase();
        // Verify domain isn't parked/for-sale and actually relates to the company
        if (
          /\b(domain is for sale|buy this domain|this domain may be for sale|sedo|hugedomains|godaddy parked|dan\.com)\b/i.test(
            lowerText
          )
        ) {
          return null;
        }
        const brandHit = !primaryBrand || lowerText.includes(primaryBrand);
        if (!brandHit) return null;
        return page;
      } catch {
        return null;
      }
    })
  );

  const verifiedPage = checks.find((p) => p !== null);
  if (!verifiedPage) {
    return { websiteUrl: '', companyAddress: '', bestEmail: '', emailType: 'none', emails: [], phones: [] };
  }

  const crawled = await crawlCompanyWebsiteForContacts(verifiedPage.finalUrl, timeoutMs + 500, companyName);
  const classified = classifyAndRankCompanyEmails({
    emails: [...crawled.emails, ...verifiedPage.emails],
    companyName,
    companyWebsiteUrl: verifiedPage.finalUrl,
    scrapedFromOfficialWebsite: true,
  });
  const phones = Array.from(new Set([...crawled.phones, ...verifiedPage.phones]));
  return {
    websiteUrl: verifiedPage.finalUrl,
    companyAddress: crawled.companyAddress,
    bestEmail: classified.bestEmail,
    emailType: classified.emailType,
    emails: classified.allVerifiedEmails.map((e) => e.email),
    phones,
  };
}

/**
 * Extracts an external company website URL from a job board detail page (e.g. Internshala).
 */
export async function extractCompanyWebsiteFromJobPage(jobUrl: string, timeoutMs = 4500): Promise<{
  websiteUrl: string;
  description: string;
  skills: string[];
  emails: string[];
  phones: string[];
}> {
  try {
    const safeUrl = assertSafePublicUrl(jobUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(safeUrl, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      },
    });
    clearTimeout(timer);
    if (!res.ok) {
      return { websiteUrl: '', description: '', skills: [], emails: [], phones: [] };
    }

    const html = await res.text();
    const $ = cheerio.load(html);

    let websiteUrl = '';
    const candidateLinks = $('.website_link a, a[rel="noopener"], a[target="_blank"]');
    candidateLinks.each((_, el) => {
      if (websiteUrl) return;
      const href = ($(el).attr('href') || '').trim();
      const text = ($(el).text() || '').trim().toLowerCase();
      if (!href.startsWith('http://') && !href.startsWith('https://')) return;
      const lowerHref = href.toLowerCase();
      if (
        lowerHref.includes('internshala.com') ||
        lowerHref.includes('linkedin.com') ||
        lowerHref.includes('facebook.com') ||
        lowerHref.includes('instagram.com') ||
        lowerHref.includes('twitter.com') ||
        lowerHref.includes('x.com') ||
        lowerHref.includes('youtube.com') ||
        lowerHref.includes('play.google.com') ||
        lowerHref.includes('apps.apple.com')
      ) {
        return;
      }
      if (text.includes('website') || $(el).closest('.website_link').length > 0) {
        websiteUrl = href;
      }
    });

    const skills = $('.round_tabs')
      .map((_, el) => $(el).text().replace(/\s+/g, ' ').trim())
      .get()
      .filter((s) => s.length >= 2 && s.length <= 60)
      .slice(0, 12);

    const description = $('.text-container')
      .map((_, el) => $(el).text().replace(/\s+/g, ' ').trim())
      .get()
      .filter((t) => t.length > 25)
      .join('\n\n')
      .slice(0, 4000);

    // Only scan the job description text itself so board footer emails/share links are never captured
    const contacts = extractContactsFromHtmlOrText({ text: description });
    return {
      websiteUrl,
      description,
      skills,
      emails: contacts.emails,
      phones: contacts.phones,
    };
  } catch {
    return { websiteUrl: '', description: '', skills: [], emails: [], phones: [] };
  }
}

const INTERNSHALA_CATEGORY_MAP: Array<{ pattern: RegExp; slug: string }> = [
  { pattern: /\b(frontend|front[\s-]?end|react|vue|angular|next\.?js|tailwind|css|html|web\s*dev|ui\s*dev)\b/i, slug: 'web-development' },
  { pattern: /\b(full[\s-]?stack|backend|back[\s-]?end|node|java|python|software|engineer|developer|php|laravel|django|mern|devops)\b/i, slug: 'software-development' },
  { pattern: /\b(mobile|android|ios|flutter|react\s*native|swift|kotlin)\b/i, slug: 'mobile-app-development' },
  { pattern: /\b(data|analyst|analytics|ml|machine\s*learning|ai|python|sql|power\s*bi|tableau)\b/i, slug: 'data-science' },
  { pattern: /\b(ui|ux|graphic|design|figma|photoshop|illustrator|video|editor)\b/i, slug: 'graphic-design' },
  { pattern: /\b(digital\s*marketing|seo|sem|social\s*media|performance\s*marketing|growth)\b/i, slug: 'digital-marketing' },
  { pattern: /\b(marketing|brand|campaign|pr)\b/i, slug: 'marketing' },
  { pattern: /\b(sales|business\s*development|bde|bda|account\s*executive|client|consultan|outreach)\b/i, slug: 'business-development' },
  { pattern: /\b(hr|human\s*resource|recruit|talent\s*acquisition|people)\b/i, slug: 'human-resources' },
  { pattern: /\b(finance|account|audit|tax|ca|gst|tally|bookkeep|banking)\b/i, slug: 'finance' },
  { pattern: /\b(content|copywrit|writer|editor|blog|journalis|communication)\b/i, slug: 'content-writing' },
  { pattern: /\b(operations|supply\s*chain|logistics|admin|coordinator|back\s*office|customer\s*support|customer\s*service)\b/i, slug: 'operations' },
];

function pickInternshalaCitySlug(location: string): string {
  const lower = (location || '').toLowerCase();
  if (!lower || lower.includes('kolkata') || lower.includes('west bengal') || lower.includes('calcutta') || lower.includes('salt lake') || lower.includes('howrah')) {
    return 'kolkata';
  }
  const knownCities = ['bangalore', 'bengaluru', 'mumbai', 'delhi', 'hyderabad', 'pune', 'chennai', 'noida', 'gurgaon', 'ahmedabad', 'jaipur'];
  for (const city of knownCities) {
    if (lower.includes(city)) return city === 'bengaluru' ? 'bangalore' : city;
  }
  return 'kolkata';
}

/**
 * Live Kolkata / West Bengal / India job scraper (zero API keys, zero quota).
 * Scrapes live Indian openings from Internshala, matches strictly against CV + seniority,
 * opens top listings to extract the official company website, and crawls that website
 * for the company's real HR/careers email address & phone number.
 */
export async function scrapeInternshalaKolkataJobs(params: {
  roleQuery: string;
  location: string;
  keywords: string;
  cvSkills: string[];
  careerLevel: CandidateCareerLevel;
  includeIndiaWfh?: boolean;
  page?: number;
  excludeSet?: Set<string>;
  alternativeQueries?: string[];
}): Promise<{ leads: DiscoveredJobLead[]; sources: ResearchSource[] }> {
  const citySlug = pickInternshalaCitySlug(params.location);
  const combinedQuery = `${params.roleQuery} ${(params.alternativeQueries || []).slice(0, 3).join(' ')} ${params.keywords} ${params.cvSkills.slice(0, 8).join(' ')}`;

  const categorySlugs = new Set<string>();
  for (const entry of INTERNSHALA_CATEGORY_MAP) {
    if (entry.pattern.test(combinedQuery)) {
      categorySlugs.add(entry.slug);
    }
    if (categorySlugs.size >= 3) break;
  }

  const pageNum = Math.max(1, Math.min(10, Number(params.page) || 1));
  const pageSuffix = pageNum > 1 ? `page-${pageNum}/` : '';
  const urlsToFetch: Array<{ url: string; label: string }> = [];
  for (const slug of categorySlugs) {
    urlsToFetch.push({
      url: `https://internshala.com/jobs/${slug}-jobs-in-${citySlug}/${pageSuffix}`,
      label: `Internshala ${citySlug.charAt(0).toUpperCase() + citySlug.slice(1)} (${slug.replace(/-/g, ' ')}, p.${pageNum})`,
    });
  }
  urlsToFetch.push({
    url: `https://internshala.com/jobs/jobs-in-${citySlug}/${pageSuffix}`,
    label: `Internshala Live Jobs (${citySlug.charAt(0).toUpperCase() + citySlug.slice(1)}, p.${pageNum})`,
  });
  if (params.includeIndiaWfh && categorySlugs.size > 0) {
    const firstSlug = Array.from(categorySlugs)[0];
    urlsToFetch.push({
      url: `https://internshala.com/jobs/work-from-home-${firstSlug}-jobs/${pageSuffix}`,
      label: `Internshala India Remote (${firstSlug.replace(/-/g, ' ')}, p.${pageNum})`,
    });
  }

  interface RawInternshalaCard {
    title: string;
    company: string;
    location: string;
    salary: string;
    detailUrl: string;
    isWfh: boolean;
    categoryMatched: boolean;
  }

  const rawCards: RawInternshalaCard[] = [];
  const usedSources: ResearchSource[] = [];

  await Promise.all(
    urlsToFetch.slice(0, 3).map(async ({ url, label }) => {
      try {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(7000),
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
          },
        });
        if (!res.ok) return;
        const html = await res.text();
        const $ = cheerio.load(html);
        let foundInPage = 0;

        $('.individual_internship').each((_, el) => {
          const title = $(el).find('.job-internship-name, .profile a, h3').first().text().replace(/\s+/g, ' ').trim();
          const company = $(el)
            .find('.company-name, .company_name')
            .first()
            .text()
            .replace(/\s*Actively hiring\s*/gi, '')
            .replace(/\s+/g, ' ')
            .trim();
          const location = $(el)
            .find('.locations, .location_link')
            .first()
            .text()
            .replace(/\s+/g, ' ')
            .trim();
          const salary = $(el)
            .find('.desktop, .stipend')
            .first()
            .text()
            .replace(/\s+/g, ' ')
            .trim();
          const href =
            $(el).find('a.job-title-href, .profile a, a[href*="/job/detail/"]').first().attr('href') ||
            $(el).attr('data-href') ||
            '';

          if (!title || !company || !href) return;
          const detailUrl = href.startsWith('http') ? href : `https://internshala.com${href.startsWith('/') ? '' : '/'}${href}`;
          foundInPage += 1;
          rawCards.push({
            title,
            company,
            location: location || 'Kolkata, West Bengal, India',
            salary: salary || 'Not disclosed',
            detailUrl,
            isWfh: /work from home|remote/i.test(location) || url.includes('work-from-home'),
            categoryMatched: !url.endsWith(`/jobs-in-${citySlug}/`),
          });
        });

        if (foundInPage > 0) {
          usedSources.push({ title: label, url });
        }
      } catch {
        // Ignore single page failure
      }
    })
  );

  // Dedupe by company + title and score against role query + CV alternatives + CV skills
  const queryTokens = `${params.roleQuery} ${(params.alternativeQueries || []).slice(0, 3).join(' ')} ${params.keywords} ${params.cvSkills.slice(0, 10).join(' ')}`
    .toLowerCase()
    .split(/[^a-z0-9+#.]+/)
    .filter((t) => t.length >= 2);

  const seen = new Set<string>();
  const scored = rawCards
    .filter((c) => {
      if (isSeniorityMismatch(c.title, params.careerLevel)) return false;
      if (isExcludedLead(params.excludeSet, c.company, c.title, c.detailUrl)) return false;
      const key = `${c.company.toLowerCase()}::${c.title.toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((card) => {
      const titleLower = card.title.toLowerCase();
      let score = card.categoryMatched ? 14 : 2;
      for (const tok of queryTokens) {
        if (titleLower.includes(tok)) score += 10;
      }
      if (/kolkata|west bengal|salt lake/i.test(card.location)) score += 16;
      else if (card.isWfh) score += 6;
      return { card, score };
    })
    .filter((entry) => entry.score >= 12)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  // Enrich top 6 matched Kolkata jobs: ALWAYS resolve the actual company's official website & crawl its HR/Careers pages
  const enrichedLeads = await Promise.all(
    scored.map(async ({ card }) => {
      const detail = await extractCompanyWebsiteFromJobPage(card.detailUrl, 4500);
      const collectedEmails: string[] = [...detail.emails];
      const collectedPhones: string[] = [...detail.phones];
      let companyWebsite = detail.websiteUrl;
      let companyAddress = '';

      if (companyWebsite) {
        try {
          const crawled = await crawlCompanyWebsiteForContacts(companyWebsite, 4500, card.company);
          collectedEmails.push(...crawled.emails);
          collectedPhones.push(...crawled.phones);
          if (crawled.companyAddress) companyAddress = crawled.companyAddress;
        } catch {
          // ignore unreachable website
        }
      } else {
        try {
          const resolved = await resolveCompanyDomainAndCrawl(card.company, 3400);
          if (resolved.websiteUrl) companyWebsite = resolved.websiteUrl;
          if (resolved.companyAddress) companyAddress = resolved.companyAddress;
          collectedEmails.push(...resolved.emails);
          collectedPhones.push(...resolved.phones);
        } catch {
          // ignore
        }
      }

      // Strictly classify & verify email belongs to the actual company (prioritizing HR/Careers over general info@)
      const classified = classifyAndRankCompanyEmails({
        emails: collectedEmails,
        companyName: card.company,
        companyWebsiteUrl: companyWebsite,
        scrapedFromOfficialWebsite: Boolean(companyWebsite),
      });

      const contactEmail = classified.bestEmail;
      const contactPhone = collectedPhones[0] || '';

      const locDisplay = /kolkata/i.test(card.location)
        ? card.location.includes('West Bengal')
          ? card.location
          : `${card.location}, West Bengal, India`
        : card.isWfh
          ? 'Remote (India)'
          : card.location;

      const summaryBase = detail.description
        ? detail.description.slice(0, 500)
        : `Live ${card.title} opening at ${card.company} in ${locDisplay}.${card.salary ? ` Compensation: ${card.salary}.` : ''}`;

      const emailBadgeNote =
        classified.emailType === 'hr_verified'
          ? ` | Verified Company HR Email: ${contactEmail}`
          : classified.emailType === 'company_general'
            ? ` | Official Company Contact: ${contactEmail}`
            : '';

      return {
        title: card.title.slice(0, 240),
        company: card.company.slice(0, 180),
        location: (companyAddress && /kolkata|west bengal/i.test(companyAddress) ? companyAddress : locDisplay).slice(0, 180),
        workMode: (card.isWfh ? 'Remote' : 'Onsite') as DiscoveredJobLead['workMode'],
        compensation: card.salary.slice(0, 160),
        summary: `${summaryBase}${companyWebsite ? ` | Official Website: ${companyWebsite}` : ''}${companyAddress ? ` | Office Address: ${companyAddress}` : ''}${emailBadgeNote}`.slice(
          0,
          2500
        ),
        sourceUrl: card.detailUrl.slice(0, 1000),
        requirements: (detail.skills.length > 0 ? detail.skills : [card.title, 'Kolkata / India Hiring']).slice(0, 8),
        contactEmail: contactEmail.slice(0, 254),
        contactPhone: contactPhone.slice(0, 64),
        contactName: classified.emailType === 'hr_verified' ? 'HR / Recruitment Team' : '',
        sourcePortal: 'Internshala',
      } satisfies DiscoveredJobLead;
    })
  );

  return { leads: enrichedLeads, sources: usedSources };
}

/**
 * Live Paginated LinkedIn India Public Jobs Scraper (mirrors JobSpy's public guest search endpoint).
 * Fetches real LinkedIn postings for Kolkata / West Bengal / India with pagination, enriches top fresh
 * openings with their full JD + direct company HR email via official website crawl.
 */
export async function scrapeLinkedInIndiaJobs(params: {
  roleQuery: string;
  location: string;
  keywords: string;
  cvSkills: string[];
  careerLevel: CandidateCareerLevel;
  page?: number;
  excludeSet?: Set<string>;
  alternativeQueries?: string[];
}): Promise<{ leads: DiscoveredJobLead[]; sources: ResearchSource[] }> {
  const pageNum = Math.max(1, Math.min(10, Number(params.page) || 1));
  const loc = params.location.trim() || 'Kolkata, West Bengal, India';
  const queryText = sanitizeSingleRoleQuery(params.roleQuery) || params.roleQuery.trim() || 'Executive';
  const altList = (params.alternativeQueries || [])
    .map((q) => sanitizeSingleRoleQuery(q))
    .filter((q) => q && q.toLowerCase() !== queryText.toLowerCase())
    .slice(0, 3);
  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  interface RawLinkedInCard {
    jobId: string;
    title: string;
    company: string;
    location: string;
    sourceUrl: string;
    postedAt: string;
  }

  const fetchPage = async (
    startOffset: number,
    kwOverride?: string,
    includeTimeFilter = true,
    locOverride?: string
  ): Promise<{ cards: RawLinkedInCard[]; url: string; status: number }> => {
    const searchParams = new URLSearchParams({
      keywords: kwOverride || queryText,
      location: locOverride || loc,
      start: String(startOffset),
      sortBy: 'DD',
    });
    if (includeTimeFilter) {
      searchParams.set('f_TPR', 'r604800'); // Past 7 days, sorted most recent first
    }
    const url = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?${searchParams.toString()}`;
    const attemptFetch = async (): Promise<Response | null> => {
      try {
        return await fetch(url, {
          signal: AbortSignal.timeout(7000),
          headers: {
            'User-Agent': UA,
            'Accept-Language': 'en-IN,en;q=0.9',
            Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
          },
        });
      } catch {
        return null;
      }
    };

    let res = await attemptFetch();
    // Retry once with gentle backoff if LinkedIn guest endpoint returns transient 429 rate limit
    if (res && res.status === 429) {
      await new Promise((r) => setTimeout(r, 750));
      res = await attemptFetch();
    }
    if (!res || !res.ok) return { cards: [], url, status: res?.status || 0 };

    try {
      const html = await res.text();
      const $ = cheerio.load(html);
      const cards: RawLinkedInCard[] = [];

      $('li').each((_, el) => {
        const $el = $(el);
        const title = $el.find('h3.base-search-card__title').text().replace(/\s+/g, ' ').trim();
        const company = $el.find('h4.base-search-card__subtitle').text().replace(/\s+/g, ' ').trim();
        const location = $el.find('span.job-search-card__location').text().replace(/\s+/g, ' ').trim();
        const rawHref = $el.find('a.base-card__full-link').attr('href') || '';
        const postedAt = $el.find('time').attr('datetime') || $el.find('time').text().trim() || '';
        const entityUrn = $el.find('[data-entity-urn]').attr('data-entity-urn') || '';
        const idMatch = entityUrn.match(/jobPosting:(\d+)/) || rawHref.match(/-(\d{7,12})(?:\?|$)/);
        const jobId = idMatch?.[1] || '';

        if (!title || !company || !rawHref) return;
        const cleanUrl = rawHref.split('?')[0];
        cards.push({
          jobId,
          title,
          company,
          location: location || locOverride || loc,
          sourceUrl: cleanUrl,
          postedAt,
        });
      });

      return { cards, url, status: res.status };
    } catch {
      return { cards: [], url, status: res.status };
    }
  };

  const baseStart = (pageNum - 1) * 10;
  const firstBatch = await fetchPage(baseStart, queryText, true);
  let rawCards = [...firstBatch.cards];
  const sources: ResearchSource[] = [];
  if (firstBatch.cards.length > 0) {
    sources.push({
      title: `LinkedIn India Live Jobs (${queryText} · ${loc}, p.${pageNum})`,
      url: `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(queryText)}&location=${encodeURIComponent(loc)}`,
    });
  }

  // Filter out seniority mismatches & already-saved/dismissed jobs, and sort newest-first
  const filterFresh = (cards: RawLinkedInCard[]) => {
    const seen = new Set<string>();
    const filtered = cards.filter((c) => {
      if (isSeniorityMismatch(c.title, params.careerLevel)) return false;
      if (isExcludedLead(params.excludeSet, c.company, c.title, c.sourceUrl)) return false;
      const key = normalizeLeadExcludeKey(c.company, c.title);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return filtered.sort((a, b) => {
      const ta = Date.parse(a.postedAt || '') || 0;
      const tb = Date.parse(b.postedAt || '') || 0;
      return tb - ta;
    });
  };

  let freshCards = filterFresh(rawCards);

  // Search CV-derived alternative job titles sequentially (with gentle spacing) to surface strong alternatives
  for (const altQuery of altList.slice(0, 3)) {
    if (freshCards.length >= 14) break;
    await new Promise((r) => setTimeout(r, 220));
    const altBatch = await fetchPage(Math.max(0, (pageNum - 1) * 5), altQuery, true);
    if (altBatch.cards.length > 0) {
      sources.push({
        title: `LinkedIn Alternative (${altQuery} · ${loc})`,
        url: `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(altQuery)}&location=${encodeURIComponent(loc)}`,
      });
      rawCards = [...rawCards, ...altBatch.cards];
      freshCards = filterFresh(rawCards);
    }
  }

  // Auto-advance deeper LinkedIn pages (start=25, 50, 75) when earlier pages were already seen/skipped
  for (const extraStart of [baseStart + 25, baseStart + 50, baseStart + 75]) {
    if (freshCards.length >= 10) break;
    await new Promise((r) => setTimeout(r, 220));
    const deepBatch = await fetchPage(extraStart, queryText, true);
    if (deepBatch.cards.length === 0) break;
    rawCards = [...rawCards, ...deepBatch.cards];
    freshCards = filterFresh(rawCards);
  }

  // Auto-advance page or broaden query/location if still below 10 fresh LinkedIn matches
  if (freshCards.length < 10) {
    await new Promise((r) => setTimeout(r, 220));
    const broaderKw = queryText.split(/\s+/).slice(0, 2).join(' ') || queryText;
    const fallbackBatch =
      firstBatch.cards.length >= 6
        ? await fetchPage(baseStart + 10, queryText, false)
        : await fetchPage(Math.max(0, (pageNum - 1) * 5), broaderKw, false, loc);
    if (fallbackBatch.cards.length > 0 && sources.length === 0) {
      sources.push({
        title: `LinkedIn India Live Jobs (${broaderKw} · ${loc}, p.${pageNum})`,
        url: `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(broaderKw)}&location=${encodeURIComponent(loc)}`,
      });
    }
    rawCards = [...rawCards, ...fallbackBatch.cards];
    freshCards = filterFresh(rawCards);
  }

  // Final India-wide fallback if city-specific LinkedIn search yielded < 6 fresh matches
  if (freshCards.length < 6 && !/^india$/i.test(loc)) {
    await new Promise((r) => setTimeout(r, 220));
    const indiaBatch = await fetchPage(Math.max(0, (pageNum - 1) * 5), queryText, true, 'India');
    if (indiaBatch.cards.length > 0) {
      sources.push({
        title: `LinkedIn India Wide (${queryText}, p.${pageNum})`,
        url: `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(queryText)}&location=India`,
      });
      rawCards = [...rawCards, ...indiaBatch.cards];
      freshCards = filterFresh(rawCards);
    }
  }

  const topFresh = freshCards.slice(0, 15);
  const enrichedLeads = await Promise.all(
    topFresh.map(async (card, idx) => {
      let description = '';
      const collectedEmails: string[] = [];
      const collectedPhones: string[] = [];
      let companyWebsite = '';

      // 1. Fetch public LinkedIn job detail snippet (often contains real JD & sometimes recruiter email)
      if (card.jobId) {
        try {
          const detRes = await fetch(
            `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${card.jobId}`,
            {
              signal: AbortSignal.timeout(4500),
              headers: { 'User-Agent': UA, 'Accept-Language': 'en-IN,en;q=0.9' },
            }
          );
          if (detRes.ok) {
            const detHtml = await detRes.text();
            const $d = cheerio.load(detHtml);
            description = $d('.show-more-less-html__markup').text().replace(/\s+/g, ' ').trim();
            const extracted = extractContactsFromHtmlOrText({ html: detHtml, text: description });
            collectedEmails.push(...extracted.emails);
            collectedPhones.push(...extracted.phones);
          }
        } catch {
          // ignore detail timeout
        }
      }

      // 2. Resolve the company's official website & crawl its HR/Careers pages (top 8 for speed)
      if (idx < 8) {
        try {
          const resolved = await resolveCompanyDomainAndCrawl(card.company, 3200);
          if (resolved.websiteUrl) companyWebsite = resolved.websiteUrl;
          collectedEmails.push(...resolved.emails);
          collectedPhones.push(...resolved.phones);
        } catch {
          // ignore
        }
      }

      const classified = classifyAndRankCompanyEmails({
        emails: collectedEmails,
        companyName: card.company,
        companyWebsiteUrl: companyWebsite,
        scrapedFromOfficialWebsite: Boolean(companyWebsite),
      });

      const workMode: DiscoveredJobLead['workMode'] = /\b(remote|work from home|wfh)\b/i.test(
        `${card.title} ${card.location} ${description.slice(0, 400)}`
      )
        ? 'Remote'
        : /\bhybrid\b/i.test(`${card.title} ${card.location} ${description.slice(0, 400)}`)
          ? 'Hybrid'
          : 'Onsite';

      const summary = description
        ? description.slice(0, 460)
        : `Active LinkedIn opening for ${card.title} at ${card.company} in ${card.location}.`;

      return {
        title: card.title.slice(0, 240),
        company: card.company.slice(0, 180),
        location: card.location.slice(0, 180),
        workMode,
        compensation: 'See LinkedIn Posting',
        summary: `${summary}${companyWebsite ? ` | Official Website: ${companyWebsite}` : ''}`.slice(0, 2500),
        sourceUrl: card.sourceUrl.slice(0, 1000),
        requirements: ['LinkedIn Live Posting', ...params.cvSkills.slice(0, 4)],
        contactEmail: classified.bestEmail.slice(0, 254),
        contactPhone: (collectedPhones[0] || '').slice(0, 64),
        contactName: classified.emailType === 'hr_verified' ? 'HR / Recruitment Team' : '',
        sourcePortal: 'LinkedIn',
        postedAt: card.postedAt || 'Recent',
      } satisfies DiscoveredJobLead;
    })
  );

  return { leads: enrichedLeads, sources };
}

/**
 * Live Paginated Naukri.com India Recruiter Portal Scraper.
 * Uses Naukri's JSON job search endpoint with synced user Chrome cookies + authentic UA,
 * with a clean HTML/JSON-LD fallback so Akamai edge checks never crash discovery.
 */
export async function scrapeNaukriIndiaJobs(params: {
  roleQuery: string;
  location: string;
  keywords: string;
  cvSkills: string[];
  careerLevel: CandidateCareerLevel;
  page?: number;
  excludeSet?: Set<string>;
  accountEmail?: string;
}): Promise<{ leads: DiscoveredJobLead[]; sources: ResearchSource[] }> {
  const pageNum = Math.max(1, Math.min(10, Number(params.page) || 1));
  const locLower = (params.location || 'kolkata').toLowerCase();
  const cityName = locLower.includes('bengaluru') || locLower.includes('bangalore')
    ? 'Bengaluru'
    : locLower.includes('mumbai')
      ? 'Mumbai'
      : locLower.includes('delhi') || locLower.includes('ncr') || locLower.includes('noida') || locLower.includes('gurgaon')
        ? 'Delhi / NCR'
        : locLower.includes('hyderabad')
          ? 'Hyderabad'
          : locLower.includes('pune')
            ? 'Pune'
            : locLower.includes('chennai')
              ? 'Chennai'
              : 'Kolkata';
  const citySlug = cityName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const cleanRole = (params.roleQuery || 'customer support').trim();
  const roleSlug = cleanRole
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .split('-')
    .slice(0, 4)
    .join('-');

  const syncedAuth = getSyncedPortalCookiesForScraper('naukri', params.accountEmail);
  const UA =
    syncedAuth.userAgent ||
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  interface RawNaukriCard {
    title: string;
    company: string;
    location: string;
    salary: string;
    experience: string;
    summary: string;
    skills: string[];
    postedAt: string;
    sourceUrl: string;
  }

  const rawCards: RawNaukriCard[] = [];
  const sources: ResearchSource[] = [];

  // 1. Primary: Naukri jobapi v3 search (fast structured JSON)
  const apiUrl = `https://www.naukri.com/jobapi/v3/search?noOfResults=16&urlType=search_by_key_loc&searchType=adv&keyword=${encodeURIComponent(
    cleanRole
  )}&location=${encodeURIComponent(cityName)}&pageNo=${pageNum}&k=${encodeURIComponent(
    cleanRole
  )}&l=${encodeURIComponent(cityName)}&seoKey=${encodeURIComponent(
    `${roleSlug}-jobs-in-${citySlug}`
  )}&src=jobsearchDesk`;

  try {
    const headers: Record<string, string> = {
      'User-Agent': UA,
      Accept: 'application/json',
      'Accept-Language': 'en-IN,en;q=0.9',
      appid: '109',
      systemid: 'Naukri',
      Referer: `https://www.naukri.com/${roleSlug}-jobs-in-${citySlug}`,
      Origin: 'https://www.naukri.com',
    };
    if (syncedAuth.cookieHeader) {
      headers.Cookie = syncedAuth.cookieHeader;
    }
    const res = await fetch(apiUrl, {
      signal: AbortSignal.timeout(7000),
      headers,
    });
    if (res.ok) {
      const json = (await res.json().catch(() => null)) as {
        jobDetails?: Array<{
          title?: string;
          companyName?: string;
          jdURL?: string;
          jobDescription?: string;
          tagsAndSkills?: string;
          footerPlaceholderLabel?: string;
          placeholders?: Array<{ type?: string; label?: string }>;
        }>;
      } | null;

      if (Array.isArray(json?.jobDetails) && json.jobDetails.length > 0) {
        sources.push({
          title: `Naukri.com Live Search: ${cleanRole} in ${cityName}`,
          url: `https://www.naukri.com/${roleSlug}-jobs-in-${citySlug}`,
        });
        for (const item of json.jobDetails) {
          const title = String(item.title || '').trim();
          const company = String(item.companyName || '').trim();
          if (!title || !company) continue;
          const placeholders = Array.isArray(item.placeholders) ? item.placeholders : [];
          const loc =
            placeholders.find((p) => p.type === 'location')?.label || `${cityName}, India`;
          const salary =
            placeholders.find((p) => p.type === 'salary')?.label || 'Not disclosed';
          const experience =
            placeholders.find((p) => p.type === 'experience')?.label || '';
          const rawUrl = String(item.jdURL || '').trim();
          const sourceUrl = rawUrl.startsWith('http')
            ? rawUrl
            : rawUrl
              ? `https://www.naukri.com${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`
              : `https://www.naukri.com/${roleSlug}-jobs-in-${citySlug}`;
          const skills = String(item.tagsAndSkills || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 8);
          const cleanDesc = htmlToCleanText(String(item.jobDescription || '')).slice(0, 500);

          rawCards.push({
            title,
            company,
            location: loc,
            salary,
            experience,
            summary: cleanDesc,
            skills,
            postedAt: String(item.footerPlaceholderLabel || 'Recent').trim(),
            sourceUrl,
          });
        }
      }
    }
  } catch {
    // fallback below
  }

  // 2. Fallback: Public HTML page + JSON-LD extraction if API was rate-limited
  if (rawCards.length === 0) {
    const htmlUrl = `https://www.naukri.com/${roleSlug}-jobs-in-${citySlug}${pageNum > 1 ? `-${pageNum}` : ''}`;
    try {
      const headers: Record<string, string> = {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-IN,en;q=0.9',
      };
      if (syncedAuth.cookieHeader) {
        headers.Cookie = syncedAuth.cookieHeader;
      }
      const res = await fetch(htmlUrl, {
        signal: AbortSignal.timeout(6500),
        headers,
      });
      if (res.ok) {
        const html = await res.text();
        if (!/access denied|akamai/i.test(html.slice(0, 1200))) {
          const $ = cheerio.load(html);
          $('article.jobTuple, .srp-jobtuple-wrapper, [data-job-id]').each((_, el) => {
            const $el = $(el);
            const titleEl = $el.find('a.title, a[href*="/job-listings-"]').first();
            const title = titleEl.text().replace(/\s+/g, ' ').trim();
            const href = titleEl.attr('href') || '';
            const company = $el.find('a.comp-name, .comp-name, .subTitle').first().text().replace(/\s+/g, ' ').trim();
            if (!title || !company) return;
            const loc = $el.find('.locWdth, .location').first().text().replace(/\s+/g, ' ').trim() || `${cityName}, India`;
            const salary = $el.find('.sal-wrap, .salary').first().text().replace(/\s+/g, ' ').trim() || 'Not disclosed';
            const exp = $el.find('.expwdth, .experience').first().text().replace(/\s+/g, ' ').trim();
            const sourceUrl = href.startsWith('http') ? href : href ? `https://www.naukri.com${href}` : htmlUrl;
            rawCards.push({
              title,
              company,
              location: loc,
              salary,
              experience: exp,
              summary: $el.find('.job-desc').first().text().replace(/\s+/g, ' ').trim(),
              skills: [],
              postedAt: $el.find('.job-post-day').first().text().replace(/\s+/g, ' ').trim() || 'Recent',
              sourceUrl,
            });
          });
          if (rawCards.length > 0) {
            sources.push({ title: `Naukri.com: ${cleanRole} in ${cityName}`, url: htmlUrl });
          }
        }
      }
    } catch {
      // ignore fallback timeout
    }
  }

  const seenKeys = new Set<string>();
  const filteredCards = rawCards
    .filter((c) => {
      if (isSeniorityMismatch(c.title, params.careerLevel, c.experience)) return false;
      if (isExcludedLead(params.excludeSet, c.company, c.title, c.sourceUrl)) return false;
      const key = buildCompanyRoleKey(c.company, c.title);
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    })
    .slice(0, 6);

  const enrichedLeads = await Promise.all(
    filteredCards.map(async (card, idx) => {
      let companyWebsite = '';
      const collectedEmails: string[] = [];
      const collectedPhones: string[] = [];

      if (idx < 4) {
        try {
          const resolved = await resolveCompanyDomainAndCrawl(card.company, 2800);
          if (resolved.websiteUrl) companyWebsite = resolved.websiteUrl;
          collectedEmails.push(...resolved.emails);
          collectedPhones.push(...resolved.phones);
        } catch {
          // ignore
        }
      }

      const classified = classifyAndRankCompanyEmails({
        emails: collectedEmails,
        companyName: card.company,
        companyWebsiteUrl: companyWebsite,
        scrapedFromOfficialWebsite: Boolean(companyWebsite),
      });

      const workMode: DiscoveredJobLead['workMode'] = /\b(remote|work from home|wfh)\b/i.test(
        `${card.title} ${card.location} ${card.summary}`
      )
        ? 'Remote'
        : /\bhybrid\b/i.test(`${card.title} ${card.location} ${card.summary}`)
          ? 'Hybrid'
          : 'Onsite';

      const baseSummary =
        card.summary ||
        `Live Naukri.com opening for ${card.title} at ${card.company} in ${card.location}.${card.experience ? ` Experience: ${card.experience}.` : ''}`;

      return {
        title: card.title.slice(0, 240),
        company: card.company.slice(0, 180),
        location: card.location.slice(0, 180),
        workMode,
        compensation: (card.salary || 'Not disclosed').slice(0, 160),
        summary: `${baseSummary}${companyWebsite ? ` | Official Website: ${companyWebsite}` : ''}`.slice(0, 2500),
        sourceUrl: card.sourceUrl.slice(0, 1000),
        requirements: [
          'Naukri Live Posting',
          ...(card.skills.length > 0 ? card.skills.slice(0, 5) : params.cvSkills.slice(0, 4)),
        ],
        contactEmail: classified.bestEmail.slice(0, 254),
        contactPhone: (collectedPhones[0] || '').slice(0, 64),
        contactName: classified.emailType === 'hr_verified' ? 'HR / Recruitment Team' : '',
        sourcePortal: 'Naukri',
        postedAt: card.postedAt || 'Recent',
      } satisfies DiscoveredJobLead;
    })
  );

  return { leads: enrichedLeads, sources };
}

/**
 * Live Paginated Foundit.in (Monster India) Recruiter Portal Scraper.
 * Uses Foundit's fast public structured JSON job search API (zero quota, zero CAPTCHA),
 * searches both the primary CV role and top CV alternative titles, and enriches top
 * matches with verified company HR email/phone via official domain crawl.
 */
export async function scrapeFounditIndiaJobs(params: {
  roleQuery: string;
  location: string;
  keywords: string;
  cvSkills: string[];
  careerLevel: CandidateCareerLevel;
  page?: number;
  excludeSet?: Set<string>;
  alternativeQueries?: string[];
}): Promise<{ leads: DiscoveredJobLead[]; sources: ResearchSource[] }> {
  const pageNum = Math.max(1, Math.min(10, Number(params.page) || 1));
  const locLower = (params.location || 'kolkata').toLowerCase();
  const cityName = locLower.includes('bengaluru') || locLower.includes('bangalore')
    ? 'Bengaluru'
    : locLower.includes('mumbai')
      ? 'Mumbai'
      : locLower.includes('delhi') || locLower.includes('ncr') || locLower.includes('noida') || locLower.includes('gurgaon')
        ? 'Delhi'
        : locLower.includes('hyderabad')
          ? 'Hyderabad'
          : locLower.includes('pune')
            ? 'Pune'
            : locLower.includes('chennai')
              ? 'Chennai'
              : 'Kolkata';

  const primary = sanitizeSingleRoleQuery(params.roleQuery) || 'Customer Support';
  const queries = Array.from(
    new Set(
      [
        primary,
        ...(params.alternativeQueries || []).map((q) => sanitizeSingleRoleQuery(q)),
      ].filter(Boolean)
    )
  ).slice(0, 2);

  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  interface RawFounditCard {
    title: string;
    company: string;
    location: string;
    salary: string;
    experience: string;
    skills: string[];
    recruiterName: string;
    recruiterPhone: string;
    sourceUrl: string;
    workMode: DiscoveredJobLead['workMode'];
  }

  const rawCards: RawFounditCard[] = [];
  const sources: ResearchSource[] = [];

  const fetchFounditQuery = async (q: string, locOverride?: string) => {
    const startOffset = (pageNum - 1) * 12;
    const locParam = locOverride ?? cityName;
    const apiUrl = `https://www.foundit.in/middleware/jobsearch?query=${encodeURIComponent(
      q
    )}&locations=${encodeURIComponent(locParam)}&limit=12&start=${startOffset}`;
    try {
      const res = await fetch(apiUrl, {
        signal: AbortSignal.timeout(7000),
        headers: {
          'User-Agent': UA,
          Accept: 'application/json',
          'Accept-Language': 'en-IN,en;q=0.9',
          Referer: 'https://www.foundit.in/',
        },
      });
      if (!res.ok) return;
      const json = (await res.json().catch(() => null)) as {
        jobSearchResponse?: {
          data?: Array<{
            title?: string;
            companyName?: string;
            locations?: string;
            minimumSalary?: { currency?: string; absoluteValue?: number; absoluteMonthlyValue?: number };
            maximumSalary?: { currency?: string; absoluteValue?: number; absoluteMonthlyValue?: number };
            minimumExperience?: { years?: number };
            maximumExperience?: { years?: number };
            skills?: string;
            seoJdUrl?: string;
            jdUrl?: string;
            redirectUrl?: string;
            recruiterName?: string;
            recruiterContactNumber?: string;
            isTestJob?: boolean;
            jobTypes?: string;
          }>;
        };
      } | null;

      const items = json?.jobSearchResponse?.data;
      if (!Array.isArray(items) || items.length === 0) return;

      sources.push({
        title: `Foundit.in (Monster India): ${q} in ${locParam || 'India'}`,
        url: `https://www.foundit.in/srp/results?query=${encodeURIComponent(q)}&locations=${encodeURIComponent(locParam)}`,
      });

      for (const item of items) {
        if (item.isTestJob) continue;
        const title = String(item.title || '').replace(/\s+/g, ' ').trim();
        const company = String(item.companyName || '').replace(/\s+/g, ' ').trim();
        if (!title || !company || /confidential|anonymous/i.test(company)) continue;

        const minSal = item.minimumSalary?.absoluteValue || 0;
        const maxSal = item.maximumSalary?.absoluteValue || 0;
        const cur = item.minimumSalary?.currency || item.maximumSalary?.currency || 'INR';
        let salary = 'Not disclosed';
        if (minSal > 0 || maxSal > 0) {
          if (cur === 'INR' && (minSal >= 100000 || maxSal >= 100000)) {
            const minL = minSal ? `${(minSal / 100000).toFixed(1).replace(/\.0$/, '')}` : '';
            const maxL = maxSal ? `${(maxSal / 100000).toFixed(1).replace(/\.0$/, '')}` : '';
            salary = minL && maxL ? `₹${minL}–${maxL} LPA` : `₹${minL || maxL} LPA`;
          } else {
            salary = `${cur} ${minSal || ''}${minSal && maxSal ? '–' : ''}${maxSal || ''}`.trim();
          }
        }

        const minExp = item.minimumExperience?.years;
        const maxExp = item.maximumExperience?.years;
        const experience =
          typeof minExp === 'number' || typeof maxExp === 'number'
            ? `${minExp ?? 0}–${maxExp ?? minExp ?? 0} yrs`
            : '';

        // Skip clearly over-experienced postings for entry-level CVs
        if (params.careerLevel === 'entry' && typeof minExp === 'number' && minExp >= 3) {
          continue;
        }
        if (params.careerLevel === 'mid' && typeof minExp === 'number' && minExp >= 6) {
          continue;
        }

        const rawPath = String(item.seoJdUrl || item.jdUrl || '').trim();
        const sourceUrl = rawPath.startsWith('http')
          ? rawPath
          : rawPath
            ? `https://www.foundit.in${rawPath.startsWith('/') ? '' : '/'}${rawPath}`
            : String(item.redirectUrl || '').startsWith('http')
              ? String(item.redirectUrl)
              : `https://www.foundit.in/srp/results?query=${encodeURIComponent(q)}`;

        const locStr = String(item.locations || `${cityName}, India`).trim();
        const skills = String(item.skills || '')
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length >= 2)
          .slice(0, 8);

        const modeHay = `${title} ${locStr} ${item.jobTypes || ''}`;
        const workMode: DiscoveredJobLead['workMode'] = /\b(remote|work from home|wfh)\b/i.test(modeHay)
          ? 'Remote'
          : /\bhybrid\b/i.test(modeHay)
            ? 'Hybrid'
            : 'Onsite';

        rawCards.push({
          title,
          company,
          location: locStr,
          salary,
          experience,
          skills,
          recruiterName: String(item.recruiterName || '').trim(),
          recruiterPhone: String(item.recruiterContactNumber || '').trim(),
          sourceUrl,
          workMode,
        });
      }
    } catch {
      // ignore single query timeout
    }
  };

  await Promise.all(queries.map((q) => fetchFounditQuery(q)));

  const seenKeys = new Set<string>();
  const filtered = rawCards
    .filter((c) => {
      if (isSeniorityMismatch(c.title, params.careerLevel, c.experience)) return false;
      if (isExcludedLead(params.excludeSet, c.company, c.title, c.sourceUrl)) return false;
      const key = normalizeLeadExcludeKey(c.company, c.title);
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    })
    .slice(0, 6);

  const enrichedLeads = await Promise.all(
    filtered.map(async (card, idx) => {
      let companyWebsite = '';
      const collectedEmails: string[] = [];
      const collectedPhones: string[] = [];
      if (card.recruiterPhone) {
        const extracted = extractContactsFromHtmlOrText({ text: card.recruiterPhone });
        collectedPhones.push(...extracted.phones);
      }

      if (idx < 4) {
        try {
          const resolved = await resolveCompanyDomainAndCrawl(card.company, 2800);
          if (resolved.websiteUrl) companyWebsite = resolved.websiteUrl;
          collectedEmails.push(...resolved.emails);
          collectedPhones.push(...resolved.phones);
        } catch {
          // ignore
        }
      }

      const classified = classifyAndRankCompanyEmails({
        emails: collectedEmails,
        companyName: card.company,
        companyWebsiteUrl: companyWebsite,
        scrapedFromOfficialWebsite: Boolean(companyWebsite),
      });

      const locDisplay = /kolkata/i.test(card.location) && !/west bengal/i.test(card.location)
        ? `${card.location}, West Bengal, India`
        : card.location;

      const summary = [
        `Live Foundit.in (Monster India) opening for ${card.title} at ${card.company} (${locDisplay}).`,
        card.experience ? `Experience: ${card.experience}.` : '',
        card.salary && card.salary !== 'Not disclosed' ? `Compensation: ${card.salary}.` : '',
        card.skills.length ? `Skills: ${card.skills.join(', ')}.` : '',
        companyWebsite ? `Official Website: ${companyWebsite}` : '',
      ]
        .filter(Boolean)
        .join(' ');

      return {
        title: card.title.slice(0, 240),
        company: card.company.slice(0, 180),
        location: locDisplay.slice(0, 180),
        workMode: card.workMode,
        compensation: card.salary.slice(0, 160),
        summary: summary.slice(0, 2500),
        sourceUrl: card.sourceUrl.slice(0, 1000),
        requirements: (card.skills.length > 0 ? card.skills : ['Foundit Live Posting', ...params.cvSkills.slice(0, 3)]).slice(0, 8),
        contactEmail: classified.bestEmail.slice(0, 254),
        contactPhone: (collectedPhones[0] || '').slice(0, 64),
        contactName:
          card.recruiterName ||
          (classified.emailType === 'hr_verified' ? 'HR / Recruitment Team' : ''),
        sourcePortal: 'Foundit',
        postedAt: 'Active Hiring',
      } satisfies DiscoveredJobLead;
    })
  );

  return { leads: enrichedLeads, sources };
}

/**
 * Live Paginated Shine.com India Recruiter Portal Scraper (HT Media — 150+ pages for Kolkata).
 * Extracts live title, company, INR salary range, experience, location, required skills, and portal URL.
 */
export async function scrapeShineIndiaJobs(params: {
  roleQuery: string;
  location: string;
  keywords: string;
  cvSkills: string[];
  careerLevel: CandidateCareerLevel;
  page?: number;
  excludeSet?: Set<string>;
  alternativeQueries?: string[];
}): Promise<{ leads: DiscoveredJobLead[]; sources: ResearchSource[] }> {
  const pageNum = Math.max(1, Math.min(12, Number(params.page) || 1));
  const locLower = (params.location || 'kolkata').toLowerCase();
  const citySlug = locLower.includes('bengaluru') || locLower.includes('bangalore')
    ? 'bangalore'
    : locLower.includes('mumbai')
      ? 'mumbai'
      : locLower.includes('delhi')
        ? 'delhi'
        : locLower.includes('hyderabad')
          ? 'hyderabad'
          : locLower.includes('pune')
            ? 'pune'
            : locLower.includes('chennai')
              ? 'chennai'
              : 'kolkata';

  const toShineSlug = (q: string) =>
    (sanitizeSingleRoleQuery(q) || q || 'customer support')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .split('-')
      .slice(0, 3)
      .join('-');

  const primarySlug = toShineSlug(params.roleQuery || 'customer support');
  const altSlug =
    (params.alternativeQueries || [])
      .map((q) => toShineSlug(q))
      .find((s) => s && s !== primarySlug) || '';

  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  interface RawShineCard {
    title: string;
    company: string;
    location: string;
    salary: string;
    experience: string;
    postedAt: string;
    skills: string[];
    sourceUrl: string;
  }

  const fetchShinePage = async (p: number, slugOverride?: string): Promise<{ cards: RawShineCard[]; url: string }> => {
    const suffix = p > 1 ? `-${p}` : '';
    const activeSlug = slugOverride || primarySlug;
    const url = `https://www.shine.com/job-search/${activeSlug}-jobs-in-${citySlug}${suffix}`;
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(6500),
        headers: { 'User-Agent': UA, 'Accept-Language': 'en-IN,en;q=0.9' },
      });
      if (!res.ok) return { cards: [], url };
      const html = await res.text();
      const $ = cheerio.load(html);
      $('style, script').remove();
      const cards: RawShineCard[] = [];

      $('article, [itemtype*="JobPosting"]').each((_, el) => {
        const $c = $(el);
        const linkEl = $c.find('a[href*="/jobs/"]').first();
        const title = linkEl.text().replace(/\s+/g, ' ').trim();
        const rawHref = linkEl.attr('href') || '';
        if (!title || !rawHref) return;

        const leafTexts: string[] = [];
        $c.find('h2, h3, p, span, div, li').each((__, ch) => {
          if ($(ch).children().length === 0) {
            const t = $(ch).text().replace(/\s+/g, ' ').trim();
            if (t && t.length > 1 && t !== title && !leafTexts.includes(t)) {
              leafTexts.push(t);
            }
          }
        });

        // Parse Shine card metadata cleanly
        const company =
          leafTexts.find(
            (t) =>
              t.length >= 3 &&
              !/^(actively hiring|be an early applicant|apply|required:|not disclosed|hot job|walk-in)/i.test(t) &&
              !/^\d+\s*(to|-)\s*\d+\s*yrs/i.test(t) &&
              !/lakh|ago|today|just now/i.test(t) &&
              !/^[A-Z]{1,2}$/.test(t)
          ) || 'Hiring Company';
        const postedAt = leafTexts.find((t) => /\b(ago|today|yesterday|just now|days?|weeks?|hours?)\b/i.test(t)) || 'Recent';
        const experience = leafTexts.find((t) => /\byrs?\b/i.test(t)) || '';
        const salary = leafTexts.find((t) => /lakh|₹|rs\.?|not disclosed/i.test(t)) || 'Not disclosed';
        const loc =
          leafTexts.find((t) =>
            new RegExp(`\\b(${citySlug}|kolkata|west bengal|salt lake|india|remote)\\b`, 'i').test(t)
          ) || `${citySlug.charAt(0).toUpperCase() + citySlug.slice(1)}, India`;

        const reqIdx = leafTexts.findIndex((t) => /^required:?$/i.test(t));
        const skills = reqIdx >= 0 ? leafTexts.slice(reqIdx + 1, reqIdx + 6) : [];
        const cleanHref = rawHref.split('?')[0];
        const sourceUrl = cleanHref.startsWith('http')
          ? cleanHref
          : `https://www.shine.com${cleanHref.startsWith('/') ? '' : '/'}${cleanHref}`;

        cards.push({
          title,
          company,
          location: loc,
          salary,
          experience,
          postedAt,
          skills,
          sourceUrl,
        });
      });

      return { cards, url };
    } catch {
      return { cards: [], url };
    }
  };

  const first = await fetchShinePage(pageNum);
  let allCards = [...first.cards];
  const sources: ResearchSource[] = [];
  if (first.cards.length > 0) {
    sources.push({
      title: `Shine.com India Recruiter Portal (${citySlug}, p.${pageNum})`,
      url: first.url,
    });
  }

  const filterFresh = (cards: RawShineCard[]) => {
    const seen = new Set<string>();
    return cards.filter((c) => {
      if (/\b(demo account|shine demo|test account|confidential|anonymous|sample company)\b/i.test(c.company)) {
        return false;
      }
      if (isSeniorityMismatch(c.title, params.careerLevel, c.experience)) return false;
      if (isExcludedLead(params.excludeSet, c.company, c.title, c.sourceUrl)) return false;
      const key = normalizeLeadExcludeKey(c.company, c.title);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };

  let fresh = filterFresh(allCards);
  if (fresh.length < 4 && altSlug) {
    const altRes = await fetchShinePage(pageNum, altSlug);
    if (altRes.cards.length > 0) {
      sources.push({
        title: `Shine.com Alternative (${altSlug.replace(/-/g, ' ')}, p.${pageNum})`,
        url: altRes.url,
      });
      allCards = [...allCards, ...altRes.cards];
      fresh = filterFresh(allCards);
    }
  }
  if (fresh.length < 4 && first.cards.length >= 8) {
    const second = await fetchShinePage(pageNum + 1);
    allCards = [...allCards, ...second.cards];
    fresh = filterFresh(allCards);
  }

  const topFresh = fresh.slice(0, 5);
  const enrichedLeads = await Promise.all(
    topFresh.map(async (card) => {
      let companyWebsite = '';
      const collectedEmails: string[] = [];
      const collectedPhones: string[] = [];

      try {
        const resolved = await resolveCompanyDomainAndCrawl(card.company, 3000);
        if (resolved.websiteUrl) companyWebsite = resolved.websiteUrl;
        collectedEmails.push(...resolved.emails);
        collectedPhones.push(...resolved.phones);
      } catch {
        // ignore
      }

      const classified = classifyAndRankCompanyEmails({
        emails: collectedEmails,
        companyName: card.company,
        companyWebsiteUrl: companyWebsite,
        scrapedFromOfficialWebsite: Boolean(companyWebsite),
      });

      const locDisplay = /kolkata/i.test(card.location) && !/west bengal/i.test(card.location)
        ? `${card.location}, West Bengal, India`
        : card.location;

      const summary = [
        `Active recruiter posting on Shine.com for ${card.title} at ${card.company} (${locDisplay}).`,
        card.experience ? `Experience: ${card.experience}.` : '',
        card.salary && card.salary !== 'Not disclosed' ? `Compensation: ${card.salary}.` : '',
        card.skills.length ? `Key Skills: ${card.skills.join(', ')}.` : '',
        companyWebsite ? `Official Website: ${companyWebsite}` : '',
      ]
        .filter(Boolean)
        .join(' ');

      return {
        title: card.title.slice(0, 240),
        company: card.company.slice(0, 180),
        location: locDisplay.slice(0, 180),
        workMode: /\b(remote|wfh|work from home)\b/i.test(`${card.title} ${card.location}`)
          ? ('Remote' as const)
          : ('Onsite' as const),
        compensation: card.salary.slice(0, 160),
        summary: summary.slice(0, 2500),
        sourceUrl: card.sourceUrl.slice(0, 1000),
        requirements: (card.skills.length > 0 ? card.skills : ['Shine.com Recruiter Posting']).slice(0, 8),
        contactEmail: classified.bestEmail.slice(0, 254),
        contactPhone: (collectedPhones[0] || '').slice(0, 64),
        contactName: classified.emailType === 'hr_verified' ? 'HR / Recruitment Team' : '',
        sourcePortal: 'Shine.com',
        postedAt: card.postedAt,
      } satisfies DiscoveredJobLead;
    })
  );

  return { leads: enrichedLeads, sources };
}

/**
 * Live Paginated Apna.co India Local Recruiter Scraper (25 Kolkata jobs/page, Salt Lake Sector V, New Town, etc.).
 */
export async function scrapeApnaIndiaJobs(params: {
  roleQuery: string;
  location: string;
  keywords: string;
  cvSkills: string[];
  careerLevel: CandidateCareerLevel;
  page?: number;
  excludeSet?: Set<string>;
  alternativeQueries?: string[];
}): Promise<{ leads: DiscoveredJobLead[]; sources: ResearchSource[] }> {
  const pageNum = Math.max(1, Math.min(12, Number(params.page) || 1));
  const locLower = (params.location || 'kolkata').toLowerCase();
  const citySlug = locLower.includes('bengaluru') || locLower.includes('bangalore')
    ? 'bengaluru-bangalore'
    : locLower.includes('mumbai')
      ? 'mumbai'
      : locLower.includes('delhi')
        ? 'delhi-ncr'
        : locLower.includes('hyderabad')
          ? 'hyderabad'
          : locLower.includes('pune')
            ? 'pune'
            : 'kolkata';

  const pickApnaCategory = (text: string): string | null => {
    const lower = (text || '').toLowerCase();
    if (/\b(customer\s*support|customer\s*service|customer\s*care|bpo|voice|chat\s*support|call\s*center|helpdesk|client\s*support)\b/i.test(lower)) {
      return 'customer_support';
    }
    if (/\b(sales|business\s*development|bde|telesales|telecaller|inside\s*sales|client\s*acquisition)\b/i.test(lower)) {
      return 'sales';
    }
    if (/\b(digital\s*marketing|marketing|social\s*media|seo|content)\b/i.test(lower)) {
      return 'marketing';
    }
    if (/\b(hr|human\s*resource|recruit|talent\s*acquisition)\b/i.test(lower)) {
      return 'hr';
    }
    if (/\b(account|finance|tally|billing|audit|gst|taxation)\b/i.test(lower)) {
      return 'accounts';
    }
    if (/\b(software|developer|engineer|frontend|backend|react|python|full[\s-]?stack|web\s*dev)\b/i.test(lower)) {
      return 'it_software';
    }
    // Note: intentionally exclude bare "office" so "MS Office" never hijacks Customer Support roles to Back Office
    if (/\b(back[\s-]?office|data\s*entry|mis\b|admin|operations|office\s*coordinator|office\s*admin)\b/i.test(lower)) {
      return 'back_office';
    }
    return null;
  };

  const categorySlugs: string[] = [];
  const pushCat = (cat: string | null) => {
    if (cat && !categorySlugs.includes(cat)) categorySlugs.push(cat);
  };
  pushCat(pickApnaCategory(params.roleQuery));
  for (const alt of params.alternativeQueries || []) {
    pushCat(pickApnaCategory(alt));
  }
  pushCat(pickApnaCategory(`${params.keywords} ${params.cvSkills.join(' ')}`));
  if (categorySlugs.length === 0) categorySlugs.push('customer_support');

  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  interface RawApnaCard {
    title: string;
    company: string;
    location: string;
    salary: string;
    workMode: DiscoveredJobLead['workMode'];
    experience: string;
    sourceUrl: string;
  }

  const fetchApnaPage = async (p: number, catSlug: string): Promise<{ cards: RawApnaCard[]; url: string }> => {
    const url = `https://apna.co/jobs/${catSlug}-jobs-in-${citySlug}${p > 1 ? `?page=${p}` : ''}`;
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(6500),
        headers: { 'User-Agent': UA, 'Accept-Language': 'en-IN,en;q=0.9' },
      });
      if (!res.ok) return { cards: [], url };
      const html = await res.text();
      const $ = cheerio.load(html);
      $('style, script').remove();
      const cards: RawApnaCard[] = [];

      $('a[href*="/job/"]').each((_, el) => {
        const $el = $(el);
        const rawHref = $el.attr('href') || '';
        const texts: string[] = [];
        $el.find('h2, h3, p, span, div').each((__, child) => {
          if ($(child).children().length === 0) {
            const t = $(child).text().replace(/\s+/g, ' ').trim();
            if (t && t.length > 1 && !texts.includes(t)) texts.push(t);
          }
        });
        if (texts.length < 2) return;
        const title = texts[0];
        const company = texts[1];
        if (!title || !company || title.length < 3 || company.length < 2) return;

        const salary = texts.find((t) => /₹|rs\.?|\d{2},\d{3}/i.test(t)) || 'Not disclosed';
        const loc =
          texts.find(
            (t) =>
              t !== title &&
              t !== company &&
              /kolkata|calcutta|salt lake|new town|bengaluru|mumbai|delhi|hyderabad|pune|remote|work from home/i.test(t)
          ) || `${citySlug.replace(/-/g, ' ')}, India`;
        const workModeText = texts.find((t) => /work from (home|office)|hybrid|remote/i.test(t)) || '';
        const workMode: DiscoveredJobLead['workMode'] = /work from home|remote/i.test(workModeText)
          ? 'Remote'
          : /hybrid/i.test(workModeText)
            ? 'Hybrid'
            : 'Onsite';
        const experience = texts.find((t) => /fresher|experience|min\.\s*\d+|yr/i.test(t)) || '';
        const sourceUrl = rawHref.startsWith('http')
          ? rawHref
          : `https://apna.co${rawHref.startsWith('/') ? '' : '/'}${rawHref}`;

        cards.push({
          title,
          company,
          location: loc.replace(/Kolkata\/Calcutta/gi, 'Kolkata, West Bengal'),
          salary,
          workMode,
          experience,
          sourceUrl: sourceUrl.split('?')[0],
        });
      });

      return { cards, url };
    } catch {
      return { cards: [], url };
    }
  };

  // Fetch primary Apna category + top CV alternative category in parallel for richer role coverage
  const activeCategories = categorySlugs.slice(0, 2);
  const categoryResults = await Promise.all(
    activeCategories.map((cat) => fetchApnaPage(pageNum, cat))
  );
  let allCards: RawApnaCard[] = [];
  const sources: ResearchSource[] = [];
  const maxCatLen = Math.max(...categoryResults.map((r) => r.cards.length), 0);
  // Interleave primary + alternative category cards so primary roles lead while alternatives surface too
  for (let i = 0; i < maxCatLen; i++) {
    for (const res of categoryResults) {
      if (res.cards[i]) allCards.push(res.cards[i]);
    }
  }
  categoryResults.forEach((res, idx) => {
    if (res.cards.length > 0) {
      sources.push({
        title: `Apna.co Live Local Jobs (${activeCategories[idx].replace(/_/g, ' ')} · ${citySlug}, p.${pageNum})`,
        url: res.url,
      });
    }
  });

  const filterFresh = (cards: RawApnaCard[]) => {
    const seen = new Set<string>();
    return cards.filter((c) => {
      if (isSeniorityMismatch(c.title, params.careerLevel, c.experience)) return false;
      if (isExcludedLead(params.excludeSet, c.company, c.title, c.sourceUrl)) return false;
      const key = normalizeLeadExcludeKey(c.company, c.title);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };

  let fresh = filterFresh(allCards);
  if (fresh.length < 4 && (categoryResults[0]?.cards.length || 0) >= 10) {
    const second = await fetchApnaPage(pageNum + 1, activeCategories[0]);
    allCards = [...allCards, ...second.cards];
    fresh = filterFresh(allCards);
  }

  const topFresh = fresh.slice(0, 6);
  const enrichedLeads = await Promise.all(
    topFresh.map(async (card) => {
      let companyWebsite = '';
      const collectedEmails: string[] = [];
      const collectedPhones: string[] = [];

      try {
        const resolved = await resolveCompanyDomainAndCrawl(card.company, 3000);
        if (resolved.websiteUrl) companyWebsite = resolved.websiteUrl;
        collectedEmails.push(...resolved.emails);
        collectedPhones.push(...resolved.phones);
      } catch {
        // ignore
      }

      const classified = classifyAndRankCompanyEmails({
        emails: collectedEmails,
        companyName: card.company,
        companyWebsiteUrl: companyWebsite,
        scrapedFromOfficialWebsite: Boolean(companyWebsite),
      });

      const summary = [
        `Active Kolkata local hiring on Apna.co for ${card.title} at ${card.company} in ${card.location}.`,
        card.salary && card.salary !== 'Not disclosed' ? `Monthly Salary: ${card.salary}.` : '',
        card.experience ? `Eligibility: ${card.experience}.` : '',
        companyWebsite ? `Official Website: ${companyWebsite}` : '',
      ]
        .filter(Boolean)
        .join(' ');

      return {
        title: card.title.slice(0, 240),
        company: card.company.slice(0, 180),
        location: card.location.slice(0, 180),
        workMode: card.workMode,
        compensation: card.salary.slice(0, 160),
        summary: summary.slice(0, 2500),
        sourceUrl: card.sourceUrl.slice(0, 1000),
        requirements: [
          'Apna Verified Local Hiring',
          ...(card.experience ? [card.experience] : []),
          ...params.cvSkills.slice(0, 3),
        ].slice(0, 8),
        contactEmail: classified.bestEmail.slice(0, 254),
        contactPhone: (collectedPhones[0] || '').slice(0, 64),
        contactName: classified.emailType === 'hr_verified' ? 'HR / Recruitment Team' : '',
        sourcePortal: 'Apna',
        postedAt: 'Active Hiring',
      } satisfies DiscoveredJobLead;
    })
  );

  return { leads: enrichedLeads, sources };
}

/**
 * Live zero-quota Kolkata / West Bengal Map Company Scraper (OpenStreetMap Photon + Domain Crawler).
 * Discovers real offices/companies in Kolkata (Salt Lake Sector V, New Town, Rajarhat, Park Street, etc.),
 * generates clickable Google Maps place URLs, and crawls their official websites for real email & phone contacts.
 */
export async function scrapePhotonKolkataCompanies(params: {
  roleQuery: string;
  location: string;
  keywords: string;
  cvSkills: string[];
  page?: number;
  excludeSet?: Set<string>;
}): Promise<{ leads: DiscoveredJobLead[]; sources: ResearchSource[] }> {
  const combined = `${params.roleQuery} ${params.keywords} ${params.cvSkills.join(' ')}`.toLowerCase();
  const pageNum = Math.max(1, Math.min(10, Number(params.page) || 1));

  // Rotate Kolkata business districts across discovery pages so each run surfaces fresh local employers
  const districtRotations = [
    ['salt lake kolkata', 'sector v kolkata', 'new town kolkata'],
    ['park street kolkata', 'rajarhat kolkata', 'ballygunge kolkata'],
    ['camac street kolkata', 'esplanade kolkata', 'howrah west bengal'],
    ['gariahat kolkata', 'dum dum kolkata', 'kasba kolkata'],
  ];
  const districtBatch = districtRotations[(pageNum - 1) % districtRotations.length];

  let searchQueries: string[] = ['technologies kolkata', 'solutions kolkata', ...districtBatch.slice(0, 2)];
  if (/\b(marketing|media|advertising|brand|creative|design|content)\b/i.test(combined)) {
    searchQueries = ['digital kolkata', 'agency kolkata', ...districtBatch.slice(0, 2)];
  } else if (/\b(finance|account|audit|tax|consult|hr|recruit|legal|business)\b/i.test(combined)) {
    searchQueries = ['consultancy kolkata', 'services kolkata', ...districtBatch.slice(0, 2)];
  } else if (/\b(sales|operations|logistics|supply|real estate|hospitality|travel|support|bpo)\b/i.test(combined)) {
    searchQueries = ['infotech kolkata', 'services kolkata', ...districtBatch.slice(0, 2)];
  }
  if (pageNum > 1) {
    searchQueries = [...districtBatch, 'pvt ltd kolkata'];
  }

  const targetLocLower = (params.location || '').toLowerCase();
  const useKolkataMode =
    !targetLocLower.trim() ||
    targetLocLower.includes('kolkata') ||
    targetLocLower.includes('west bengal') ||
    targetLocLower.includes('howrah');
  const cityToken = (params.location || 'Kolkata').split(',')[0]?.trim() || 'Kolkata';

  let activeSearchQueries = searchQueries;
  if (!useKolkataMode) {
    activeSearchQueries = [
      `${params.roleQuery} ${cityToken}`.trim(),
      `technologies ${cityToken}`.trim(),
      `services ${cityToken}`.trim(),
      `solutions ${cityToken}`.trim(),
    ];
  }

  interface MapOffice {
    name: string;
    address: string;
    mapsUrl: string;
    lat?: number;
    lng?: number;
  }

  const foundOffices: MapOffice[] = [];
  const seenNames = new Set<string>();

  const runPhotonQuery = async (q: string) => {
    try {
      const geoBias = useKolkataMode ? '&lat=22.5726&lon=88.4312' : '';
      const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}${geoBias}&osm_tag=office&limit=8`;
      const res = await fetch(url, {
        signal: AbortSignal.timeout(5000),
        headers: {
          'User-Agent': 'AI-Career-Consultancy/1.0 (Employer Map Discovery)',
          Accept: 'application/json',
        },
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        features?: Array<{
          geometry?: {
            coordinates?: [number, number];
          };
          properties?: {
            name?: string;
            street?: string;
            district?: string;
            locality?: string;
            city?: string;
            county?: string;
            state?: string;
            country?: string;
            postcode?: string;
          };
        }>;
      };

      for (const feat of data.features || []) {
        const p = feat.properties;
        if (!p?.name || p.name.trim().length < 3) continue;
        const stateOrCity = `${p.city || ''} ${p.county || ''} ${p.state || ''} ${p.country || ''}`.toLowerCase();
        if (useKolkataMode) {
          if (!stateOrCity.includes('kolkata') && !stateOrCity.includes('west bengal') && !stateOrCity.includes('howrah')) {
            continue;
          }
        } else if (cityToken && !stateOrCity.includes(cityToken.toLowerCase()) && !stateOrCity.includes('india')) {
          continue;
        }
        const cleanName = p.name.trim();
        // Exclude non-corporate government/public buildings
        if (
          /\b(directorate|ministry|commissionerate|municipal|municipality|corporation\s+office|police|thana|court|post\s*office|hospital|clinic|school|college|university|temple|mosque|church|gurudwara|railway|metro\s+station|ordnance|treasury|collectorate|panchayat|block\s+development)\b/i.test(
            cleanName
          )
        ) {
          continue;
        }
        const key = cleanName.toLowerCase();
        if (seenNames.has(key)) continue;
        seenNames.add(key);

        const coords = feat.geometry?.coordinates;
        const lng = Array.isArray(coords) && typeof coords[0] === 'number' && Number.isFinite(coords[0]) ? coords[0] : undefined;
        const lat = Array.isArray(coords) && typeof coords[1] === 'number' && Number.isFinite(coords[1]) ? coords[1] : undefined;

        const addressParts = [p.street, p.locality || p.district, p.city || cityToken, p.state || (useKolkataMode ? 'West Bengal' : ''), p.postcode]
          .filter(Boolean)
          .join(', ');
        const mapsUrl =
          typeof lat === 'number' && typeof lng === 'number'
            ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${cleanName}, ${addressParts}`)}`
            : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${cleanName}, ${addressParts}`)}`;

        foundOffices.push({
          name: cleanName,
          address: addressParts || `${cityToken}, India`,
          mapsUrl,
          lat,
          lng,
        });
      }
    } catch {
      // ignore single query error
    }
  };

  await Promise.all(activeSearchQueries.slice(0, 3).map(runPhotonQuery));

  // Ensure every domain/industry gets real offices even when specialized OSM tags are sparse
  if (foundOffices.length < 5) {
    const fallbackQs = useKolkataMode
      ? ['pvt ltd kolkata', 'company kolkata', 'solutions kolkata']
      : [`pvt ltd ${cityToken}`, `company ${cityToken}`, `office ${cityToken}`];
    await Promise.all(fallbackQs.map(runPhotonQuery));
  }

  const freshOffices = foundOffices.filter((o) => {
    const leadTitle = `${params.roleQuery} (Direct Local Outreach)`;
    return !isExcludedLead(params.excludeSet, o.name, leadTitle, o.mapsUrl);
  });

  const selectedOffices = freshOffices.slice(0, 8);
  const sources: ResearchSource[] = selectedOffices.map((o) => ({
    title: `Google Maps: ${o.name}`,
    url: o.mapsUrl,
  }));

  const leads = await Promise.all(
    selectedOffices.map(async (office) => {
      let websiteUrl = '';
      let contactEmail = '';
      let contactPhone = '';

      try {
        const resolved = await resolveCompanyDomainAndCrawl(office.name, 3400);
        websiteUrl = resolved.websiteUrl;
        contactEmail = resolved.emails[0] || '';
        contactPhone = resolved.phones[0] || '';
      } catch {
        // ignore
      }

      let websiteHost = '';
      if (websiteUrl) {
        try {
          websiteHost = new URL(websiteUrl).hostname.replace(/^www\./, '');
        } catch {
          websiteHost = '';
        }
      }

      const hostingInfo = websiteHost
        ? `Official Website (${websiteHost}) · Google Maps Office`
        : 'Google Maps & OpenStreetMap Office Directory';

      const applyInstructions = contactEmail
        ? `Direct HR Email (${contactEmail}) verified. Click Send Tailored Email or Queue for automatic email outreach, or call/visit ${office.address}.`
        : websiteHost
          ? `Hosted on ${websiteHost}. Open Official Website to submit on their Careers page, call ${contactPhone || 'office reception'}, or check exact office pin on Google Maps.`
          : `Local office listing in ${office.address}. Open Google Maps pin to view office phone/directions, or click Auto-Email / Flag to track manual outreach.`;

      return {
        title: `${params.roleQuery} (Direct Local Outreach)`.slice(0, 240),
        company: office.name.slice(0, 180),
        location: office.address.slice(0, 180),
        workMode: 'Onsite' as const,
        compensation: 'Direct Company Outreach (Google Maps)',
        summary: `Verified local office in ${office.address}. Discovered via Map employer directory for direct CV + cover letter outreach.${websiteUrl ? ` Official Website: ${websiteUrl}` : ''}`.slice(
          0,
          2500
        ),
        sourceUrl: (websiteUrl || office.mapsUrl).slice(0, 1000),
        requirements: [`${cityToken} Local Employer`, ...params.cvSkills.slice(0, 4)],
        contactEmail: contactEmail.slice(0, 254),
        contactPhone: contactPhone.slice(0, 64),
        contactName: '',
        sourcePortal: 'Google Maps',
        postedAt: 'Direct Office',
        lat: office.lat,
        lng: office.lng,
        mapUrl: office.mapsUrl,
        hostingInfo,
        applyInstructions,
      } satisfies DiscoveredJobLead;
    })
  );

  return { leads, sources };
}

async function fetchRemoteOkJobs(): Promise<ScrapedBoardJob[]> {
  const res = await fetch('https://remoteok.com/api', {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'AI-Career-Consultancy/1.0',
    },
    signal: AbortSignal.timeout(7000),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as Array<{
    position?: string;
    company?: string;
    location?: string;
    salary_min?: number;
    salary_max?: number;
    description?: string;
    url?: string;
    apply_url?: string;
    tags?: string[];
  }>;
  if (!Array.isArray(data)) return [];
  return data
    .filter((j) => j && j.position && j.company)
    .slice(0, 80)
    .map((j) => {
      const rawHtml = String(j.description || '');
      const plainText = htmlToCleanText(rawHtml);
      const contacts = extractContactsFromHtmlOrText({ html: rawHtml, text: plainText });
      const comp =
        j.salary_min && j.salary_max
          ? `$${j.salary_min.toLocaleString()} - $${j.salary_max.toLocaleString()}`
          : 'Not disclosed';
      return {
        title: String(j.position || '').slice(0, 240),
        company: String(j.company || '').slice(0, 180),
        location: String(j.location || 'Worldwide').slice(0, 180),
        workMode: 'Remote' as const,
        compensation: comp.slice(0, 160),
        plainText,
        sourceUrl: String(j.url || j.apply_url || '').slice(0, 1000),
        tags: Array.isArray(j.tags) ? j.tags.map((t) => String(t)).slice(0, 10) : [],
        boardName: 'RemoteOK',
        contactEmail: contacts.emails[0] || '',
        contactPhone: contacts.phones[0] || '',
      };
    });
}

async function fetchWeWorkRemotelyJobs(): Promise<ScrapedBoardJob[]> {
  const res = await fetch('https://weworkremotely.com/remote-jobs.rss', {
    headers: { Accept: 'application/xml,text/xml' },
    signal: AbortSignal.timeout(7000),
  });
  if (!res.ok) return [];
  const xml = await res.text();
  const $ = cheerio.load(xml, { xmlMode: true });
  const results: ScrapedBoardJob[] = [];

  $('item')
    .slice(0, 80)
    .each((_, el) => {
      const rawTitle = $(el).find('title').first().text().trim();
      const link = $(el).find('link').first().text().trim();
      const region = $(el).find('region').first().text().trim() || 'Worldwide';
      const category = $(el).find('category').first().text().trim();
      const rawDesc = $(el).find('description').first().text();
      if (!rawTitle || !link) return;

      const colonIdx = rawTitle.indexOf(':');
      const company = colonIdx > 0 ? rawTitle.slice(0, colonIdx).trim() : 'Remote Employer';
      const title = colonIdx > 0 ? rawTitle.slice(colonIdx + 1).trim() : rawTitle;
      const plainText = htmlToCleanText(rawDesc);
      const contacts = extractContactsFromHtmlOrText({ html: rawDesc, text: plainText });

      results.push({
        title: title.slice(0, 240),
        company: company.slice(0, 180),
        location: region.slice(0, 180),
        workMode: 'Remote',
        compensation: 'Not disclosed',
        plainText,
        sourceUrl: link.slice(0, 1000),
        tags: category ? [category] : [],
        boardName: 'WeWorkRemotely',
        contactEmail: contacts.emails[0] || '',
        contactPhone: contacts.phones[0] || '',
      });
    });

  return results;
}

export async function scrapeMultiBoardJobs(params: {
  primarySearchTerm: string;
  roleQuery: string;
  location: string;
  roleTokens: string[];
  customPortalUrls: string[];
  includeRemoteInternational?: boolean;
}): Promise<{ jobs: ScrapedBoardJob[]; boardSources: ResearchSource[] }> {
  const includeRemote = params.includeRemoteInternational !== false;
  const customUrls = Array.isArray(params.customPortalUrls) ? params.customPortalUrls : [];

  const [remotive, arbeitnow, jobicy, himalayas, themuse, remoteok, wwr, customArrays] = await Promise.all([
    includeRemote ? fetchRemotiveJobs(params.primarySearchTerm).catch(() => [] as ScrapedBoardJob[]) : Promise.resolve([]),
    includeRemote ? fetchArbeitnowJobs().catch(() => [] as ScrapedBoardJob[]) : Promise.resolve([]),
    includeRemote ? fetchJobicyJobs(params.primarySearchTerm).catch(() => [] as ScrapedBoardJob[]) : Promise.resolve([]),
    includeRemote ? fetchHimalayasJobs().catch(() => [] as ScrapedBoardJob[]) : Promise.resolve([]),
    includeRemote ? fetchTheMuseJobs(params.location).catch(() => [] as ScrapedBoardJob[]) : Promise.resolve([]),
    includeRemote ? fetchRemoteOkJobs().catch(() => [] as ScrapedBoardJob[]) : Promise.resolve([]),
    includeRemote ? fetchWeWorkRemotelyJobs().catch(() => [] as ScrapedBoardJob[]) : Promise.resolve([]),
    Promise.all(
      customUrls.map((url) =>
        scrapeCustomPortalUrl(url, params.roleQuery, params.location, params.roleTokens).catch(
          () => [] as ScrapedBoardJob[]
        )
      )
    ),
  ]);

  let pool: ScrapedBoardJob[] = [
    ...customArrays.flat(),
    ...remoteok,
    ...wwr,
    ...remotive,
    ...jobicy,
    ...himalayas,
    ...arbeitnow,
    ...themuse,
  ];

  if (includeRemote && pool.length < 6 && params.roleTokens.length > 1) {
    try {
      const broader = await fetchRemotiveJobs(params.roleTokens[0]);
      pool = [...pool, ...broader];
    } catch {
      // ignore
    }
  }

  const boardSources: ResearchSource[] = [
    { title: 'RemoteOK Live Feed', url: 'https://remoteok.com' },
    { title: 'WeWorkRemotely Live Feed', url: 'https://weworkremotely.com' },
    { title: 'Remotive Live Feed', url: 'https://remotive.com/remote-jobs' },
    { title: 'Jobicy Live Remote API', url: 'https://jobicy.com' },
    { title: 'Himalayas Live Tech Jobs', url: 'https://himalayas.app/jobs' },
    { title: 'Arbeitnow Job Board', url: 'https://www.arbeitnow.com/jobs' },
    { title: 'The Muse Public Jobs', url: 'https://www.themuse.com/jobs' },
  ];

  return { jobs: pool, boardSources };
}
