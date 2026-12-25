import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  FIELD_LIMITS,
  sanitizeSafeHttpUrl,
  type ApplicationStage,
  type CandidateProfile,
  type FitEvaluation,
  type InterviewPrep,
  type JobApplication,
  type JobSourceType,
  type ReviewAudit,
  type TailoredPackage,
  type WorkMode,
  type WorkspaceSettings,
} from '../types/cadence';

function clip(val: string | undefined | null, max: number): string {
  return (val || '').trim().slice(0, max);
}

function clipList(items: string[] | undefined, maxItems: number, maxItemLen = 900): string[] {
  if (!Array.isArray(items)) return [];
  return items
    .map((s) => String(s || '').trim().slice(0, maxItemLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

export async function ensureUserWorkspace(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    const email = clip(user.email, FIELD_LIMITS.email);
    const displayName = clip(user.displayName || user.email?.split('@')[0] || 'Candidate', FIELD_LIMITS.fullName);

    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: user.uid,
        email,
        displayName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const data = snap.data();
      if (data.email !== email || data.displayName !== displayName) {
        await updateDoc(ref, {
          email,
          displayName,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadCandidateProfile(uid: string): Promise<CandidateProfile | null> {
  const path = `users/${uid}/profiles/master`;
  const ref = doc(db, 'users', uid, 'profiles', 'master');
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return null;
    return snap.data() as CandidateProfile;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveCandidateProfile(
  uid: string,
  profile: CandidateProfile,
  existsAlready: boolean
): Promise<void> {
  const path = `users/${uid}/profiles/master`;
  const ref = doc(db, 'users', uid, 'profiles', 'master');

  const sanitizedFields = {
    fullName: clip(profile.fullName, FIELD_LIMITS.fullName),
    headline: clip(profile.headline, FIELD_LIMITS.headline),
    email: clip(profile.email, FIELD_LIMITS.email),
    phone: clip(profile.phone, FIELD_LIMITS.phone),
    location: clip(profile.location, FIELD_LIMITS.location),
    portfolioUrl: sanitizeSafeHttpUrl(profile.portfolioUrl, FIELD_LIMITS.url),
    linkedinUrl: sanitizeSafeHttpUrl(profile.linkedinUrl, FIELD_LIMITS.url),
    summary: clip(profile.summary, FIELD_LIMITS.summary),
    rawCvText: clip(profile.rawCvText, FIELD_LIMITS.rawCvText),
    skills: clipList(profile.skills, FIELD_LIMITS.maxSkills, 120),
    experiences: (profile.experiences || []).slice(0, FIELD_LIMITS.maxExperiences).map((exp, idx) => ({
      id: exp.id || `exp-${idx + 1}`,
      role: clip(exp.role, 160),
      company: clip(exp.company, 160),
      location: clip(exp.location, 120),
      dates: clip(exp.dates, 80),
      bullets: clipList(exp.bullets, 12, 600),
    })),
    projects: (profile.projects || []).slice(0, FIELD_LIMITS.maxProjects).map((proj, idx) => ({
      id: proj.id || `proj-${idx + 1}`,
      name: clip(proj.name, 160),
      roleOrContext: clip(proj.roleOrContext, 160),
      dates: clip(proj.dates, 80),
      description: clip(proj.description, 1200),
      technologies: clipList(proj.technologies, 16, 80),
    })),
    education: (profile.education || []).slice(0, FIELD_LIMITS.maxEducation).map((edu, idx) => ({
      id: edu.id || `edu-${idx + 1}`,
      degree: clip(edu.degree, 180),
      institution: clip(edu.institution, 180),
      dates: clip(edu.dates, 80),
      details: clip(edu.details, 600),
    })),
    hardGates: {
      targetRoles: clipList(profile.hardGates?.targetRoles, 15, 120),
      preferredLocations: clipList(profile.hardGates?.preferredLocations, 15, 120),
      allowedWorkModes: (profile.hardGates?.allowedWorkModes || ['Remote', 'Hybrid']).filter((m): m is WorkMode =>
        ['Remote', 'Hybrid', 'Onsite', 'Unspecified'].includes(m)
      ),
      minCompensation: clip(profile.hardGates?.minCompensation, 120),
      visaRequirement: clip(profile.hardGates?.visaRequirement, 240),
      dealBreakers: clipList(profile.hardGates?.dealBreakers, 20, 200),
      experienceLevel: ['auto', 'fresher', 'entry', 'mid', 'senior'].includes(
        String(profile.hardGates?.experienceLevel || '')
      )
        ? profile.hardGates?.experienceLevel
        : 'auto',
      truthfulnessRule: clip(profile.hardGates?.truthfulnessRule, 1000),
    },
    updatedAt: serverTimestamp(),
  };

  try {
    if (existsAlready) {
      await updateDoc(ref, sanitizedFields);
    } else {
      await setDoc(ref, {
        ownerId: uid,
        ...sanitizedFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existsAlready ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export function subscribeUserJobs(
  uid: string,
  onData: (jobs: JobApplication[]) => void,
  onError: (err: Error) => void
): () => void {
  const path = `users/${uid}/jobs`;
  const q = query(
    collection(db, 'users', uid, 'jobs'),
    where('ownerId', '==', uid),
    limit(100)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const jobs: JobApplication[] = snapshot.docs
        .map((d) => ({
          ...(d.data() as Omit<JobApplication, 'id'>),
          id: d.id,
        }))
        .sort((a, b) => {
          const aMs =
            typeof (a.updatedAt as { toMillis?: () => number } | undefined)?.toMillis === 'function'
              ? (a.updatedAt as { toMillis: () => number }).toMillis()
              : 0;
          const bMs =
            typeof (b.updatedAt as { toMillis?: () => number } | undefined)?.toMillis === 'function'
              ? (b.updatedAt as { toMillis: () => number }).toMillis()
              : 0;
          return bMs - aMs;
        });
      onData(jobs);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export interface NewJobInput {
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
  contactEmail?: string;
  contactPhone?: string;
  contactName?: string;
  initialFitScore?: number;
}

export async function createJobRecord(uid: string, input: NewJobInput): Promise<string> {
  const safeId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const path = `users/${uid}/jobs/${safeId}`;
  const ref = doc(db, 'users', uid, 'jobs', safeId);

  const workMode: WorkMode = ['Remote', 'Hybrid', 'Onsite', 'Unspecified'].includes(input.workMode)
    ? input.workMode
    : 'Unspecified';

  const initialFit =
    typeof input.initialFitScore === 'number' && Number.isFinite(input.initialFitScore)
      ? Math.max(-1, Math.min(100, Math.round(input.initialFitScore)))
      : -1;

  const payload = {
    ownerId: uid,
    title: clip(input.title, FIELD_LIMITS.jobTitle) || 'Untitled Role',
    company: clip(input.company, FIELD_LIMITS.company) || 'Unknown Company',
    location: clip(input.location, FIELD_LIMITS.jobLocation) || 'Unspecified',
    workMode,
    compensation: clip(input.compensation, FIELD_LIMITS.compensation) || 'Not disclosed',
    sourceUrl: sanitizeSafeHttpUrl(input.sourceUrl, FIELD_LIMITS.sourceUrl),
    sourceType: input.sourceType,
    description: clip(input.description, FIELD_LIMITS.description),
    requirements: clipList(input.requirements, FIELD_LIMITS.maxRequirements, 900),
    niceToHaves: clipList(input.niceToHaves, FIELD_LIMITS.maxNiceToHaves, 900),
    stage: 'saved' as ApplicationStage,
    notes: '',
    appliedDate: '',
    fitScore: initialFit,
    contactEmail: clip(input.contactEmail, FIELD_LIMITS.contactEmail),
    contactPhone: clip(input.contactPhone, FIELD_LIMITS.contactPhone),
    contactName: clip(input.contactName, FIELD_LIMITS.contactName),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(ref, payload);
    return safeId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function saveJobEvaluation(
  uid: string,
  jobId: string,
  evaluation: FitEvaluation,
  currentStage: ApplicationStage
): Promise<void> {
  const path = `users/${uid}/jobs/${jobId}`;
  const ref = doc(db, 'users', uid, 'jobs', jobId);
  const nextStage: ApplicationStage = currentStage === 'saved' ? 'evaluated' : currentStage;
  try {
    await updateDoc(ref, {
      fitScore: Math.max(0, Math.min(100, Math.round(evaluation.overallScore))),
      evaluation,
      stage: nextStage,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function saveJobTailoredPackage(
  uid: string,
  jobId: string,
  tailoredPackage: TailoredPackage,
  currentStage: ApplicationStage,
  clearReviewAudit = false
): Promise<void> {
  const path = `users/${uid}/jobs/${jobId}`;
  const ref = doc(db, 'users', uid, 'jobs', jobId);
  const nextStage: ApplicationStage =
    currentStage === 'saved' || currentStage === 'evaluated' ? 'tailored' : currentStage;

  const updates: Record<string, unknown> = {
    tailoredPackage,
    stage: nextStage,
    updatedAt: serverTimestamp(),
  };
  if (clearReviewAudit) {
    updates.reviewAudit = null;
  }

  try {
    await updateDoc(ref, updates);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function saveJobReviewAudit(
  uid: string,
  jobId: string,
  reviewAudit: ReviewAudit,
  updatedPackage?: TailoredPackage
): Promise<void> {
  const path = `users/${uid}/jobs/${jobId}`;
  const ref = doc(db, 'users', uid, 'jobs', jobId);
  const updates: Record<string, unknown> = {
    reviewAudit,
    updatedAt: serverTimestamp(),
  };
  if (updatedPackage) {
    updates.tailoredPackage = updatedPackage;
  }
  try {
    await updateDoc(ref, updates);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function saveJobInterviewPrep(
  uid: string,
  jobId: string,
  interviewPrep: InterviewPrep
): Promise<void> {
  const path = `users/${uid}/jobs/${jobId}`;
  const ref = doc(db, 'users', uid, 'jobs', jobId);
  try {
    await updateDoc(ref, {
      interviewPrep,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateJobOutcome(
  uid: string,
  jobId: string,
  fields: {
    stage?: ApplicationStage;
    appliedDate?: string;
    notes?: string;
    contactEmail?: string;
    contactPhone?: string;
    contactName?: string;
  }
): Promise<void> {
  const path = `users/${uid}/jobs/${jobId}`;
  const ref = doc(db, 'users', uid, 'jobs', jobId);
  const updates: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (fields.stage !== undefined) updates.stage = fields.stage;
  if (fields.appliedDate !== undefined) updates.appliedDate = clip(fields.appliedDate, FIELD_LIMITS.appliedDate);
  if (fields.notes !== undefined) updates.notes = clip(fields.notes, FIELD_LIMITS.notes);
  if (fields.contactEmail !== undefined) updates.contactEmail = clip(fields.contactEmail, FIELD_LIMITS.contactEmail);
  if (fields.contactPhone !== undefined) updates.contactPhone = clip(fields.contactPhone, FIELD_LIMITS.contactPhone);
  if (fields.contactName !== undefined) updates.contactName = clip(fields.contactName, FIELD_LIMITS.contactName);

  try {
    await updateDoc(ref, updates);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteJobRecord(uid: string, jobId: string): Promise<void> {
  const path = `users/${uid}/jobs/${jobId}`;
  const ref = doc(db, 'users', uid, 'jobs', jobId);
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function clearAllUserJobs(uid: string): Promise<number> {
  const path = `users/${uid}/jobs`;
  try {
    let totalDeleted = 0;
    // Loop in batches of 100 until all user jobs are cleanly removed
    for (let round = 0; round < 10; round++) {
      const q = query(
        collection(db, 'users', uid, 'jobs'),
        where('ownerId', '==', uid),
        limit(100)
      );
      const snap = await getDocs(q);
      if (snap.empty) break;
      await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
      totalDeleted += snap.docs.length;
      if (snap.docs.length < 100) break;
    }
    return totalDeleted;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

const PROTECTED_APPLIED_STAGES = new Set<string>([
  'applied',
  'screening',
  'interview',
  'offer',
  'signed',
]);

export async function clearUnappliedUserJobs(uid: string): Promise<number> {
  const path = `users/${uid}/jobs`;
  try {
    const q = query(
      collection(db, 'users', uid, 'jobs'),
      where('ownerId', '==', uid),
      limit(300)
    );
    const snap = await getDocs(q);
    if (snap.empty) return 0;
    const toDelete = snap.docs.filter((d) => {
      const stage = String((d.data() as { stage?: string }).stage || 'saved');
      return !PROTECTED_APPLIED_STAGES.has(stage);
    });
    if (toDelete.length === 0) return 0;
    await Promise.all(toDelete.map((d) => deleteDoc(d.ref)));
    return toDelete.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteCandidateProfile(uid: string): Promise<void> {
  const path = `users/${uid}/profiles/master`;
  const ref = doc(db, 'users', uid, 'profiles', 'master');
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function loadWorkspaceSettings(uid: string): Promise<WorkspaceSettings | null> {
  const path = `users/${uid}/settings/workspace`;
  const ref = doc(db, 'users', uid, 'settings', 'workspace');
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return null;
    return snap.data() as WorkspaceSettings;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveWorkspaceSettings(
  uid: string,
  settings: WorkspaceSettings,
  existsAlready: boolean
): Promise<void> {
  const path = `users/${uid}/settings/workspace`;
  const ref = doc(db, 'users', uid, 'settings', 'workspace');

  const sanitizedFields = {
    theme: settings.theme === 'dark' ? 'dark' : 'light',
    autoSave: Boolean(settings.autoSave),
    autoSaveDiscovery: Boolean(settings.autoSaveDiscovery),
    whatsappNumber: clip(settings.whatsappNumber, 32),
    defaultReplyToEmail: clip(settings.defaultReplyToEmail, FIELD_LIMITS.email),
    connectedPortals: {
      linkedin: Boolean(settings.connectedPortals?.linkedin),
      naukri: Boolean(settings.connectedPortals?.naukri),
      indeed: Boolean(settings.connectedPortals?.indeed),
      glassdoor: Boolean(settings.connectedPortals?.glassdoor),
      wellfound: Boolean(settings.connectedPortals?.wellfound),
      remotive: settings.connectedPortals?.remotive !== false,
      arbeitnow: settings.connectedPortals?.arbeitnow !== false,
      linkedinProfileUrl: sanitizeSafeHttpUrl(settings.connectedPortals?.linkedinProfileUrl || '', FIELD_LIMITS.url),
      naukriProfileUrl: sanitizeSafeHttpUrl(settings.connectedPortals?.naukriProfileUrl || '', FIELD_LIMITS.url),
      customPortalUrls: (settings.connectedPortals?.customPortalUrls || [])
        .map((u) => sanitizeSafeHttpUrl(u, FIELD_LIMITS.sourceUrl))
        .filter(Boolean)
        .slice(0, 12),
    },
    savedDiscovery: {
      roleQuery: clip(settings.savedDiscovery?.roleQuery, 200),
      location: clip(settings.savedDiscovery?.location, 160),
      workMode: clip(settings.savedDiscovery?.workMode || 'Any', 40),
      keywords: clip(settings.savedDiscovery?.keywords, 300),
      leads: (settings.savedDiscovery?.leads || []).slice(0, 20).map((lead) => ({
        title: clip(lead.title, 240),
        company: clip(lead.company, 180),
        location: clip(lead.location, 180),
        workMode: (['Remote', 'Hybrid', 'Onsite', 'Unspecified'].includes(lead.workMode)
          ? lead.workMode
          : 'Unspecified') as WorkMode,
        compensation: clip(lead.compensation, 160),
        summary: clip(lead.summary, 2500),
        sourceUrl: sanitizeSafeHttpUrl(lead.sourceUrl, FIELD_LIMITS.sourceUrl),
        requirements: clipList(lead.requirements, 12, 300),
        contactEmail: clip(lead.contactEmail, FIELD_LIMITS.contactEmail),
        contactPhone: clip(lead.contactPhone, FIELD_LIMITS.contactPhone),
        contactName: clip(lead.contactName, FIELD_LIMITS.contactName),
        ...(typeof lead.matchRating === 'number' && Number.isFinite(lead.matchRating)
          ? { matchRating: Math.max(0, Math.min(100, Math.round(lead.matchRating))) }
          : {}),
        ...(lead.matchReason ? { matchReason: clip(lead.matchReason, 240) } : {}),
        ...(lead.sourcePortal ? { sourcePortal: clip(lead.sourcePortal, 60) } : {}),
        ...(lead.postedAt ? { postedAt: clip(lead.postedAt, 60) } : {}),
      })),
      sources: (settings.savedDiscovery?.sources || [])
        .slice(0, 14)
        .map((src) => ({
          title: clip(src.title, 140),
          url: sanitizeSafeHttpUrl(src.url, FIELD_LIMITS.sourceUrl),
        }))
        .filter((s) => Boolean(s.url)),
      mapsLeads: (settings.savedDiscovery?.mapsLeads || []).slice(0, 15).map((lead) => ({
        title: clip(lead.title, 240),
        company: clip(lead.company, 180),
        location: clip(lead.location, 180),
        workMode: (['Remote', 'Hybrid', 'Onsite', 'Unspecified'].includes(lead.workMode)
          ? lead.workMode
          : 'Unspecified') as WorkMode,
        compensation: clip(lead.compensation, 160),
        summary: clip(lead.summary, 2500),
        sourceUrl: sanitizeSafeHttpUrl(lead.sourceUrl, FIELD_LIMITS.sourceUrl),
        requirements: clipList(lead.requirements, 12, 300),
        contactEmail: clip(lead.contactEmail, FIELD_LIMITS.contactEmail),
        contactPhone: clip(lead.contactPhone, FIELD_LIMITS.contactPhone),
        contactName: clip(lead.contactName, FIELD_LIMITS.contactName),
        ...(lead.sourcePortal ? { sourcePortal: clip(lead.sourcePortal, 60) } : {}),
      })),
      updatedAtIso: clip(settings.savedDiscovery?.updatedAtIso, 40),
      queuedJobIds: Array.from(
        new Set(
          (settings.savedDiscovery?.queuedJobIds || [])
            .map((id) => clip(id, 80))
            .filter(Boolean)
        )
      ).slice(0, 80),
      dismissedKeys: Array.from(
        new Set(
          (settings.savedDiscovery?.dismissedKeys || [])
            .map((k) => clip(k, 260))
            .filter(Boolean)
        )
      ).slice(0, 200),
      discoveryPage: Math.max(1, Math.min(20, Math.round(Number(settings.savedDiscovery?.discoveryPage) || 1))),
      followUpRecords: Object.fromEntries(
        Object.entries(settings.savedDiscovery?.followUpRecords || {})
          .slice(0, 120)
          .filter(([k]) => Boolean(k && k.length <= 80))
          .map(([jobId, rec]) => [
            jobId,
            {
              followUpCount: Math.max(0, Math.min(50, Math.round(Number(rec?.followUpCount) || 0))),
              lastEmailFollowUpAt: clip(rec?.lastEmailFollowUpAt, 40),
              lastCallFollowUpAt: clip(rec?.lastCallFollowUpAt, 40),
              nextFollowUpDueAt: clip(rec?.nextFollowUpDueAt, 40),
              callNotes: clip(rec?.callNotes, 500),
              responded: Boolean(rec?.responded),
              portalApplied: Boolean(rec?.portalApplied),
              portalAppliedAt: clip(rec?.portalAppliedAt, 40),
              emailSent: Boolean(rec?.emailSent),
              emailSentAt: clip(rec?.emailSentAt, 40),
              emailSkipped: Boolean(rec?.emailSkipped),
            },
          ])
      ),
    },
    updatedAt: serverTimestamp(),
  };

  try {
    if (existsAlready) {
      await updateDoc(ref, sanitizedFields);
    } else {
      await setDoc(ref, {
        ownerId: uid,
        ...sanitizedFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existsAlready ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}
