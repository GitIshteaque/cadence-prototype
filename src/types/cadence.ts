export type WorkMode = 'Remote' | 'Hybrid' | 'Onsite' | 'Unspecified';

export type JobSourceType = 'search' | 'url' | 'paste';

export type ApplicationStage =
  | 'saved'
  | 'evaluated'
  | 'tailored'
  | 'applied'
  | 'screening'
  | 'interview'
  | 'offer'
  | 'signed'
  | 'rejected'
  | 'withdrawn';

export const APPLICATION_STAGES: { id: ApplicationStage; label: string; group: 'prep' | 'active' | 'closed' }[] = [
  { id: 'saved', label: 'Saved', group: 'prep' },
  { id: 'evaluated', label: 'Evaluated', group: 'prep' },
  { id: 'tailored', label: 'Tailored', group: 'prep' },
  { id: 'applied', label: 'Applied', group: 'active' },
  { id: 'screening', label: 'Screening', group: 'active' },
  { id: 'interview', label: 'Interview', group: 'active' },
  { id: 'offer', label: 'Offer', group: 'active' },
  { id: 'signed', label: 'Signed', group: 'closed' },
  { id: 'rejected', label: 'Rejected', group: 'closed' },
  { id: 'withdrawn', label: 'Withdrawn', group: 'closed' },
];

export const FIELD_LIMITS = {
  fullName: 160,
  headline: 240,
  email: 254,
  phone: 64,
  location: 160,
  url: 400,
  sourceUrl: 1000,
  summary: 3000,
  rawCvText: 30000,
  jobTitle: 240,
  company: 180,
  jobLocation: 180,
  compensation: 160,
  description: 35000,
  notes: 6000,
  appliedDate: 40,
  contactEmail: 254,
  contactPhone: 64,
  contactName: 120,
  maxSkills: 40,
  maxExperiences: 20,
  maxProjects: 15,
  maxEducation: 10,
  maxRequirements: 40,
  maxNiceToHaves: 30,
} as const;

export interface ProfileExperience {
  id: string;
  role: string;
  company: string;
  location: string;
  dates: string;
  bullets: string[];
}

export interface ProfileProject {
  id: string;
  name: string;
  roleOrContext: string;
  dates: string;
  description: string;
  technologies: string[];
}

export interface ProfileEducation {
  id: string;
  degree: string;
  institution: string;
  dates: string;
  details: string;
}

export type ExperienceLevelPreference = 'auto' | 'fresher' | 'entry' | 'mid' | 'senior';

export interface HardGatePreferences {
  targetRoles: string[];
  preferredLocations: string[];
  allowedWorkModes: WorkMode[];
  minCompensation: string;
  visaRequirement: string;
  dealBreakers: string[];
  truthfulnessRule: string;
  experienceLevel?: ExperienceLevelPreference;
}

export interface CandidateProfile {
  ownerId: string;
  fullName: string;
  headline: string;
  email: string;
  phone: string;
  location: string;
  portfolioUrl: string;
  linkedinUrl: string;
  summary: string;
  rawCvText: string;
  skills: string[];
  experiences: ProfileExperience[];
  projects: ProfileProject[];
  education: ProfileEducation[];
  hardGates: HardGatePreferences;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface HardGateCheck {
  gate: string;
  status: 'pass' | 'warn' | 'fail';
  reason: string;
}

export interface DimensionScore {
  name: string;
  score: number;
  rationale: string;
}

export interface FitEvaluation {
  overallScore: number;
  verdict: 'Strong Match' | 'Worth Tailoring' | 'Stretch' | 'Skip';
  hardGatesPassed: boolean;
  hardGateChecks: HardGateCheck[];
  dimensions: DimensionScore[];
  strengths: string[];
  gaps: string[];
  positioningAngle: string;
  evaluatedAt: string;
}

export interface TailoredCvExperience {
  role: string;
  company: string;
  location: string;
  dates: string;
  bullets: string[];
}

export interface TailoredCvProject {
  name: string;
  context: string;
  dates: string;
  summary: string;
}

export interface TailoredCvEducation {
  degree: string;
  institution: string;
  dates: string;
  details: string;
}

export interface TailoredCv {
  fullName: string;
  headline: string;
  contactLine: string;
  summary: string;
  skills: string[];
  experiences: TailoredCvExperience[];
  projects: TailoredCvProject[];
  education: TailoredCvEducation[];
}

export interface TailoredCoverLetter {
  date: string;
  recipientLine: string;
  salutation: string;
  opening: string;
  bodyParagraphs: string[];
  closing: string;
  signOff: string;
}

export interface TailoredPackage {
  cv: TailoredCv;
  coverLetter: TailoredCoverLetter;
  tailoringNotes: string[];
  revisionCount: number;
  generatedAt: string;
}

export interface ResearchSource {
  title: string;
  url: string;
}

export interface TruthfulnessFlag {
  severity: 'high' | 'medium' | 'low';
  section: string;
  claim: string;
  issue: string;
  recommendation: string;
}

export interface CritiqueItem {
  id: string;
  target: 'cv' | 'coverLetter' | 'both';
  priority: 'high' | 'medium' | 'low';
  issue: string;
  suggestedFix: string;
}

export interface ReviewAudit {
  companySummary: string;
  companyCultureSignals: string[];
  companySources: ResearchSource[];
  atsScore: number;
  matchedKeywords: string[];
  missingKeywords: string[];
  truthfulnessScore: number;
  truthfulnessFlags: TruthfulnessFlag[];
  critiqueItems: CritiqueItem[];
  overallVerdict: string;
  reviewedAt: string;
}

export interface InterviewQuestion {
  id: string;
  category: 'screening' | 'technical' | 'behavioral';
  question: string;
  whyTheyAsk: string;
  suggestedAnswerOutline: string;
  storyAnchor: string;
}

export interface InterviewPrep {
  companyBrief: string;
  focusAreas: string[];
  questions: InterviewQuestion[];
  questionsToAsk: string[];
  practicedIds: string[];
  generatedAt: string;
}

export interface JobApplication {
  id: string;
  ownerId: string;
  title: string;
  company: string;
  location: string;
  workMode: WorkMode;
  compensation: string;
  sourceUrl: string;
  sourceType: JobSourceType;
  description: string;
  requirements: string[];
  niceToHaves: string[];
  stage: ApplicationStage;
  notes: string;
  appliedDate: string;
  fitScore: number; // -1 if unevaluated, 0..100 once evaluated
  contactEmail?: string;
  contactPhone?: string;
  contactName?: string;
  evaluation?: FitEvaluation | null;
  tailoredPackage?: TailoredPackage | null;
  reviewAudit?: ReviewAudit | null;
  interviewPrep?: InterviewPrep | null;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DiscoveredJobLead {
  title: string;
  company: string;
  location: string;
  workMode: WorkMode;
  compensation: string;
  summary: string;
  sourceUrl: string;
  requirements: string[];
  contactEmail?: string;
  contactPhone?: string;
  contactName?: string;
  matchRating?: number; // 0..100 automatic CV match rating
  matchReason?: string;
  sourcePortal?: string;
  postedAt?: string;
  lat?: number;
  lng?: number;
  mapUrl?: string;
  hostingInfo?: string;
  applyInstructions?: string;
}

export interface FlaggedJobItem {
  id: string;
  jobId?: string;
  company: string;
  title: string;
  location: string;
  portal: string;
  sourceUrl: string;
  contactEmail?: string;
  contactPhone?: string;
  reason: string;
  screenshotDataUrl?: string;
  flaggedAt: string;
}

export interface FollowUpRecord {
  followUpCount: number;
  lastEmailFollowUpAt?: string;
  lastCallFollowUpAt?: string;
  nextFollowUpDueAt?: string;
  callNotes?: string;
  responded?: boolean;
  portalApplied?: boolean;
  portalAppliedAt?: string;
  portalName?: string;
  emailSent?: boolean;
  emailSentAt?: string;
  emailFrom?: string;
  emailMessageId?: string;
  emailError?: string;
  emailSkipped?: boolean;
}

export function createEmptyProfile(ownerId: string, email = '', displayName = ''): CandidateProfile {
  return {
    ownerId,
    fullName: displayName.slice(0, FIELD_LIMITS.fullName),
    headline: '',
    email: email.slice(0, FIELD_LIMITS.email),
    phone: '',
    location: '',
    portfolioUrl: '',
    linkedinUrl: '',
    summary: '',
    rawCvText: '',
    skills: [],
    experiences: [],
    projects: [],
    education: [],
    hardGates: {
      targetRoles: [],
      preferredLocations: [],
      allowedWorkModes: ['Remote', 'Hybrid'],
      minCompensation: '',
      visaRequirement: '',
      dealBreakers: [],
      experienceLevel: 'auto',
      truthfulnessRule:
        'Never invent metrics, technologies, titles, or dates. Only reframe and prioritize verified accomplishments from the master profile.',
    },
  };
}

export interface ConnectedPortalsConfig {
  linkedin: boolean;
  naukri: boolean;
  indeed: boolean;
  glassdoor: boolean;
  wellfound: boolean;
  remotive: boolean;
  arbeitnow: boolean;
  linkedinProfileUrl: string;
  naukriProfileUrl: string;
  customPortalUrls: string[];
}

export interface SavedDiscoveryState {
  roleQuery: string;
  location: string;
  workMode: string;
  keywords: string;
  leads: DiscoveredJobLead[];
  sources: ResearchSource[];
  updatedAtIso: string;
  queuedJobIds?: string[];
  followUpRecords?: Record<string, FollowUpRecord>;
  dismissedKeys?: string[];
  discoveryPage?: number;
  flaggedJobs?: FlaggedJobItem[];
  mapsLeads?: DiscoveredJobLead[];
}

export interface WorkspaceSettings {
  ownerId: string;
  theme: 'light' | 'dark';
  autoSave: boolean;
  autoSaveDiscovery: boolean;
  whatsappNumber: string;
  defaultReplyToEmail: string;
  connectedPortals: ConnectedPortalsConfig;
  savedDiscovery: SavedDiscoveryState;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export function createDefaultSettings(ownerId: string, email = ''): WorkspaceSettings {
  return {
    ownerId,
    theme: 'light',
    autoSave: true,
    autoSaveDiscovery: true,
    whatsappNumber: '',
    defaultReplyToEmail: email.slice(0, FIELD_LIMITS.email),
    connectedPortals: {
      linkedin: true,
      naukri: true,
      indeed: true,
      glassdoor: false,
      wellfound: true,
      remotive: true,
      arbeitnow: true,
      linkedinProfileUrl: '',
      naukriProfileUrl: '',
      customPortalUrls: [],
    },
    savedDiscovery: {
      roleQuery: '',
      location: '',
      workMode: 'Any',
      keywords: '',
      leads: [],
      sources: [],
      updatedAtIso: '',
      queuedJobIds: [],
      followUpRecords: {},
      dismissedKeys: [],
      discoveryPage: 1,
      flaggedJobs: [],
    },
  };
}

export function sanitizeSafeHttpUrl(raw: string, maxLen: number = FIELD_LIMITS.sourceUrl): string {
  const trimmed = (raw || '').trim().slice(0, maxLen);
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString().slice(0, maxLen);
    }
    return '';
  } catch {
    return '';
  }
}
