import type { FollowUpRecord, JobApplication } from '../types/cadence';

const CONSULTANCY_NAME_PATTERN =
  /\b(consult(?:ing|ancy|ants?)|staffing|manpower|placement|recruit(?:ing|ment|ers?)|talent\s*(?:acquisition|solutions|hub|connect|search)?|hr\s*(?:solutions|services|consult|partner)|outsourcing|2coms|teamlease|quess|randstad|adecco|kelly\s*services|abc\s*consultants|michael\s*page|kforce|robert\s*half|apex\s*systems|allegis|tek\s*systems|pyramid\s*consulting|magna\s*infotech)\b/i;

export function isRecruitmentConsultancy(
  company: string,
  sourceUrl?: string,
  description?: string
): boolean {
  const comp = (company || '').trim();
  if (CONSULTANCY_NAME_PATTERN.test(comp)) return true;

  const url = (sourceUrl || '').toLowerCase();
  if (/(2coms|teamlease|quesscorp|randstad|adecco|consultancy|staffing|placement)/i.test(url)) {
    return true;
  }

  const descHead = (description || '').slice(0, 600);
  if (/\b(hiring for our client|recruitment agency|staffing consultancy|placement agency)\b/i.test(descHead)) {
    return true;
  }

  return false;
}

export interface ApplicationChannelStatus {
  portalApplied: boolean;
  emailSent: boolean;
  emailPending: boolean;
  emailSkipped: boolean;
  isConsultancy: boolean;
}

export function getApplicationChannelStatus(
  job: JobApplication,
  rec?: FollowUpRecord
): ApplicationChannelStatus {
  const notesLower = (job.notes || '').toLowerCase();
  const inferredPortal =
    notesLower.includes('applied via browser agent') ||
    notesLower.includes('portal agent') ||
    notesLower.includes('applied on job portal');
  const portalApplied = Boolean(rec?.portalApplied || inferredPortal);

  const emailSkipped = Boolean(rec?.emailSkipped);
  const explicitEmailSent = rec?.emailSent === true;
  // Legacy applied jobs that were NOT portal-only applied are treated as emailed
  const emailSent =
    explicitEmailSent ||
    (job.stage === 'applied' && !portalApplied && !emailSkipped && Boolean(job.contactEmail?.trim()));

  const emailPending = portalApplied && !emailSent && !emailSkipped;
  const isConsultancy = isRecruitmentConsultancy(job.company, job.sourceUrl, job.description);

  return {
    portalApplied,
    emailSent,
    emailPending,
    emailSkipped,
    isConsultancy,
  };
}
