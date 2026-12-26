import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Flag,
  LayoutGrid,
  List,
  Loader2,
  Mail,
  MapPin,
  Phone,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { AutoApplyLogEntry, AutoApplyPhase, JobRunOutcome } from '../hooks/useAutoApplyEngine';
import { pipelineApi, type MasterRunReport, type MasterRunReportJobItem } from '../lib/pipelineApi';
import type {
  CandidateProfile,
  FlaggedJobItem,
  FollowUpRecord,
  JobApplication,
  TailoredPackage,
} from '../types/cadence';

declare global {
  interface Window {
    CadenceAndroid?: {
      dial?: (phone: string) => void;
      shareWhatsAppWithCv?: (phone: string, company: string, zone: string, introText: string) => void;
      openPortal?: (url: string) => void;
    };
  }
}

function sanitizeEntryRole(raw?: string): string {
  const cleaned = String(raw || '')
    .split('|')
    .map((part) => part.trim())
    .filter((part) => part && !/\b(lead|manager|director|head|vp|chief)\b/i.test(part));
  return cleaned[0] || 'Customer Support Executive';
}

function cleanCompanyDisplay(raw?: string): string {
  return String(raw || 'Company')
    .replace(/[\u{1F1E6}-\u{1F1FF}\uFFFD]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeWhatsAppPhone(raw?: string): string {
  const digits = String(raw || '').replace(/\D/g, '').replace(/^0+/, '');
  if (!digits) return '';
  if (digits.length === 10) return `91${digits}`;
  if (digits.startsWith('91') && digits.length >= 12) return digits;
  return digits.length >= 8 && !digits.startsWith('91') ? `91${digits}` : digits;
}

interface MapsOfficeLead {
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
}

interface CallPrepScript {
  callIntro: string;
  directAsk: string;
  emailIntro: string;
}

interface ApplyQueueViewProps {
  jobs: JobApplication[];
  queuedJobIds: string[];
  followUpRecords: Record<string, FollowUpRecord>;
  profile?: CandidateProfile;
  profileReady: boolean;
  isAutoApplying: boolean;
  activeJobId: string | null;
  activePhase: AutoApplyPhase;
  queuedRunIds: string[];
  jobOutcomes: Record<string, JobRunOutcome>;
  activityLog: AutoApplyLogEntry[];
  onOpenLiveView: () => void;
  onStartAutoApplyAll: (targetJobs: JobApplication[]) => void;
  onStartAutoApplyOne: (job: JobApplication) => void;
  onCancelQueuedRunJob: (jobId: string) => void;
  onClearActivityLog: () => void;
  onAddToQueue: (jobIds: string[]) => Promise<void>;
  onRemoveFromQueue: (jobId: string) => Promise<void>;
  onClearQueue: () => Promise<void>;
  onClearAll: () => Promise<void>;
  onMarkAppliedManual: (job: JobApplication) => Promise<void>;
  onDeleteJob: (job: JobApplication) => Promise<void>;
  onOpenJob: (jobId: string) => void;
  onGoDiscover: () => void;
  onGoProfile: () => void;
  onRunMasterAutopilot?: () => void;
  autopilotBusy?: boolean;
  masterMemoryRefreshTick?: number;
  flaggedJobs?: FlaggedJobItem[];
  onRetryFlaggedJob?: (item: FlaggedJobItem) => Promise<void>;
  onMarkFlaggedApplied?: (item: FlaggedJobItem) => Promise<void>;
  onDismissFlaggedJob?: (flaggedId: string) => Promise<void>;
  onClearFlaggedJobs?: () => Promise<void>;
}

function getSourceHost(url: string): string {
  if (!url) return 'Direct';
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    if (host.includes('linkedin')) return 'LinkedIn';
    if (host.includes('naukri')) return 'Naukri';
    if (host.includes('foundit') || host.includes('monsterindia')) return 'Foundit';
    if (host.includes('apna')) return 'Apna';
    if (host.includes('internshala')) return 'Internshala';
    if (host.includes('shine')) return 'Shine';
    return host;
  } catch {
    return 'Portal';
  }
}

function formatReportOutcomeLabel(outcome: MasterRunReportJobItem['outcome']): { label: string; cls: string } {
  if (outcome === 'portal_and_email') return { label: 'Portal + HR Email', cls: 'text-[#15803D]' };
  if (outcome === 'portal_only') return { label: 'Portal Applied', cls: 'text-[#15803D]' };
  if (outcome === 'email_only') return { label: 'HR Email Sent', cls: 'text-[#B45309]' };
  if (outcome === 'flagged') return { label: 'Flagged for Manual Check', cls: 'text-[#B45309]' };
  if (outcome === 'qualification_skipped') return { label: 'Skipped (Qualification)', cls: 'text-[#B45309]' };
  if (outcome === 'suspicion_skipped') return { label: 'Skipped (Safety Notice)', cls: 'text-[#B45309]' };
  if (outcome === 'auto_removed') return { label: 'Dead-End Removed', cls: 'text-[#52525B]' };
  if (outcome === 'skipped') return { label: 'Skipped', cls: 'text-[#71717A]' };
  return { label: 'Needs Attention', cls: 'text-[#B91C1C]' };
}

export const ApplyQueueView: React.FC<ApplyQueueViewProps> = ({
  jobs,
  queuedJobIds,
  followUpRecords,
  profile,
  profileReady,
  isAutoApplying,
  activeJobId,
  activePhase,
  queuedRunIds,
  jobOutcomes,
  activityLog,
  onOpenLiveView,
  onStartAutoApplyAll,
  onStartAutoApplyOne,
  onCancelQueuedRunJob,
  onClearActivityLog,
  onAddToQueue,
  onRemoveFromQueue,
  onClearQueue,
  onClearAll,
  onMarkAppliedManual,
  onDeleteJob,
  onOpenJob,
  onGoDiscover,
  onGoProfile,
  onRunMasterAutopilot,
  autopilotBusy,
  masterMemoryRefreshTick = 0,
  flaggedJobs = [],
  onRetryFlaggedJob,
  onMarkFlaggedApplied,
  onDismissFlaggedJob,
  onClearFlaggedJobs,
}) => {
  const [lastRunReport, setLastRunReport] = useState<MasterRunReport | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [expandedShotId, setExpandedShotId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    pipelineApi
      .getMasterAgentMemory()
      .then(({ data }) => {
        if (!cancelled) {
          setLastRunReport(data.lastRunReport || null);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [masterMemoryRefreshTick, activityLog.length]);
  const unappliedJobs = useMemo(
    () =>
      jobs.filter(
        (j) =>
          !j.requirements?.includes('GMAPS_OFFICE') &&
          j.stage !== 'applied' &&
          j.stage !== 'screening' &&
          j.stage !== 'interview' &&
          j.stage !== 'offer' &&
          j.stage !== 'signed' &&
          j.stage !== 'rejected' &&
          j.stage !== 'withdrawn'
      ),
    [jobs]
  );

  const queuedSet = useMemo(() => new Set(queuedJobIds), [queuedJobIds]);

  const queuedJobs = useMemo(() => {
    const map = new Map(unappliedJobs.map((j) => [j.id, j]));
    const seen = new Set<string>();
    const out: JobApplication[] = [];
    for (const id of queuedJobIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const job = map.get(id);
      if (job) out.push(job);
    }
    return out;
  }, [unappliedJobs, queuedJobIds]);

  const otherSavedJobs = useMemo(
    () => unappliedJobs.filter((j) => !queuedSet.has(j.id)),
    [unappliedJobs, queuedSet]
  );

  const unqueuedForActiveRun = useMemo(
    () =>
      queuedJobs.filter(
        (j) => j.id !== activeJobId && !queuedRunIds.includes(j.id)
      ),
    [queuedJobs, activeJobId, queuedRunIds]
  );

  const [queueTab, setQueueTab] = useState<'portal' | 'maps_manual'>('portal');
  const [mapsRows, setMapsRows] = useState<MapsOfficeLead[]>([]);
  const [mapsLoading, setMapsLoading] = useState(false);
  const [mapsError, setMapsError] = useState<string | null>(null);
  const [mapsSearchFilter, setMapsSearchFilter] = useState('');
  const [callStatusByRowId, setCallStatusByRowId] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem('cadence_maps_call_statuses_v1');
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });
  const [callPrepByRowId, setCallPrepByRowId] = useState<Record<string, CallPrepScript>>({});
  const [prepLoadingId, setPrepLoadingId] = useState<string | null>(null);
  const [emailSendingId, setEmailSendingId] = useState<string | null>(null);
  const [emailSentIds, setEmailSentIds] = useState<Record<string, boolean>>({});
  const [copiedFieldId, setCopiedFieldId] = useState<string | null>(null);
  const [mapsViewMode, setMapsViewMode] = useState<'grid' | 'list'>('grid');
  const [mapsDoneByRowId, setMapsDoneByRowId] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem('cadence_maps_done_v1');
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });
  const [expandedPrepIds, setExpandedPrepIds] = useState<Record<string, boolean>>({});
  const [portalSelection, setPortalSelection] = useState<Record<string, boolean>>({});

  const selectedQueuedJobs = useMemo(
    () => queuedJobs.filter((j) => portalSelection[j.id] !== false),
    [queuedJobs, portalSelection]
  );

  const togglePortalJobSelection = (jobId: string) => {
    setPortalSelection((prev) => ({
      ...prev,
      [jobId]: prev[jobId] === false ? true : false,
    }));
  };

  const setAllPortalJobSelection = (checked: boolean) => {
    const next: Record<string, boolean> = {};
    for (const j of queuedJobs) next[j.id] = checked;
    setPortalSelection(next);
  };

  const toggleMapsDone = (rowId: string, forcedValue?: boolean) => {
    setMapsDoneByRowId((prev) => {
      const nextVal = typeof forcedValue === 'boolean' ? forcedValue : !prev[rowId];
      const next = { ...prev, [rowId]: nextVal };
      try {
        localStorage.setItem('cadence_maps_done_v1', JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  const buildWhatsAppIntro = (row: MapsOfficeLead): string => {
    const name = profile?.fullName?.trim() || 'Candidate';
    const role = sanitizeEntryRole(profile?.headline);
    const company = cleanCompanyDisplay(row.company);
    const topSkills = Array.isArray(profile?.skills) ? profile.skills.slice(0, 3).join(', ') : '';
    const zone = row.zoneLabel || 'Kolkata';
    const phoneLine = profile?.phone?.trim() ? `\nContact: ${profile.phone.trim()}` : '';
    return `Hello ${company} Hiring Team,\n\nMy name is ${name}, and I am reaching out regarding entry-level ${role} openings at your ${zone} office. I have hands-on skills in ${topSkills || 'Customer Support and CRM'} and am genuinely interested in joining your team. I am sharing my CV here for your consideration.\n\nBest regards,\n${name}${phoneLine}`;
  };

  const handleDownloadOriginalCv = () => {
    const cvText = profile?.rawCvText?.trim();
    if (!cvText) return;
    const blob = new Blob([cvText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = (profile?.fullName || 'Candidate').replace(/[^a-zA-Z0-9_-]+/g, '_');
    a.href = url;
    a.download = `${safeName}_CV.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const loadMapsOffices = async () => {
    setMapsLoading(true);
    setMapsError(null);
    try {
      const res = await fetch('/api/maps/offices');
      const json = await res.json();
      const apiRows: MapsOfficeLead[] = json?.ok && Array.isArray(json.data) ? json.data : [];

      const firestoreRows: MapsOfficeLead[] = jobs
        .filter((j) => j.requirements?.includes('GMAPS_OFFICE'))
        .map((j) => {
          let desc: Record<string, any> = {};
          try {
            desc = JSON.parse(j.description || '{}');
          } catch {
            desc = {};
          }
          return {
            id: desc.mapsRowId || j.requirements?.[1] || j.id,
            zoneId: '',
            zoneLabel: j.location || 'Kolkata',
            company: j.company,
            address: desc.address || j.location || '',
            website: desc.website || j.sourceUrl || '',
            phone: j.contactPhone || '',
            hrEmail: j.contactEmail || '',
            rating: typeof desc.rating === 'number' ? desc.rating : undefined,
            reviewCount: typeof desc.reviewCount === 'number' ? desc.reviewCount : undefined,
            verificationBadge: desc.verificationBadge,
            mapsUrl: desc.mapsUrl || j.sourceUrl || '',
            extractedAt: j.appliedDate || '',
          };
        });

      const merged = new Map<string, MapsOfficeLead>();
      for (const r of firestoreRows) {
        merged.set(`${r.company.toLowerCase()}::${r.zoneLabel.toLowerCase()}`, r);
      }
      for (const r of apiRows) {
        merged.set(`${r.company.toLowerCase()}::${r.zoneLabel.toLowerCase()}`, r);
      }
      setMapsRows(Array.from(merged.values()));
    } catch (err: any) {
      setMapsError(err?.message || 'Network error loading Google Maps offices.');
    } finally {
      setMapsLoading(false);
    }
  };

  useEffect(() => {
    void loadMapsOffices();
  }, []);

  useEffect(() => {
    if (queueTab === 'maps_manual') {
      void loadMapsOffices();
    }
  }, [queueTab]);

  const updateCallStatus = (rowId: string, status: string) => {
    setCallStatusByRowId((prev) => {
      const next = { ...prev, [rowId]: status };
      try {
        localStorage.setItem('cadence_maps_call_statuses_v1', JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  const requestCallPrep = async (row: MapsOfficeLead): Promise<CallPrepScript | null> => {
    if (callPrepByRowId[row.id]) return callPrepByRowId[row.id];
    setPrepLoadingId(row.id);
    setMapsError(null);
    const cleanRole = sanitizeEntryRole(profile?.headline);
    const cleanCompany = cleanCompanyDisplay(row.company);
    try {
      const res = await fetch('/api/maps/call-prep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidateName: profile?.fullName || 'Candidate',
          candidateHeadline: cleanRole,
          skills: Array.isArray(profile?.skills) ? profile.skills : [],
          company: cleanCompany,
          roleTitle: cleanRole,
          zoneOrAddress: row.zoneLabel || row.address,
        }),
      });
      const json = await res.json();
      if (json?.ok && json.data) {
        setCallPrepByRowId((prev) => ({ ...prev, [row.id]: json.data }));
        setExpandedPrepIds((prev) => ({ ...prev, [row.id]: true }));
        return json.data as CallPrepScript;
      }
      setMapsError(json?.error || 'Failed to generate Call Prep script.');
      return null;
    } catch (err: any) {
      setMapsError(err?.message || 'Failed to generate Call Prep script.');
      return null;
    } finally {
      setPrepLoadingId(null);
    }
  };

  const handleSendMapsIntroEmail = async (row: MapsOfficeLead) => {
    if (!row.hrEmail || emailSendingId) return;
    setEmailSendingId(row.id);
    setMapsError(null);
    try {
      const cleanRole = sanitizeEntryRole(profile?.headline);
      const cleanCompany = cleanCompanyDisplay(row.company);
      const name = profile?.fullName?.trim() || 'Candidate';
      const topSkills = Array.isArray(profile?.skills) ? profile.skills.slice(0, 4).join(', ') : 'Customer Support & CRM';
      const contactLine = [profile?.email, profile?.phone, profile?.location || 'Kolkata, India']
        .filter(Boolean)
        .join(' · ');

      const customMessage = [
        `Dear ${cleanCompany} Hiring Team,`,
        `My name is ${name}, and I am writing to express my sincere interest in entry-level ${cleanRole} opportunities at your ${row.zoneLabel || 'Kolkata'} office.`,
        `With hands-on skills in ${topSkills}, I am eager to contribute to your customer support and operations team and am available for an immediate interview or walk-in discussion.`,
        `I have attached my updated CV for your kind review. Please let me know if there is a suitable opening where I can contribute.`,
        `Warm regards,\n${name}${profile?.phone ? `\nPhone: ${profile.phone}` : ''}${profile?.email ? `\nEmail: ${profile.email}` : ''}${profile?.location ? `\nLocation: ${profile.location}` : ''}`,
      ].join('\n\n');

      const tailoredPackage: TailoredPackage = {
        cv: {
          fullName: name,
          headline: cleanRole,
          contactLine,
          summary:
            profile?.summary?.trim() ||
            `Enthusiastic ${cleanRole} with hands-on skills in ${topSkills}, focused on delivering responsive customer support and accurate CRM handling.`,
          skills: Array.isArray(profile?.skills) ? profile.skills : [],
          experiences: (profile?.experiences || []).map((exp) => ({
            role: sanitizeEntryRole(exp.role) || exp.role,
            company: exp.company,
            location: exp.location,
            dates: exp.dates,
            bullets: exp.bullets || [],
          })),
          projects: (profile?.projects || []).map((p) => ({
            name: p.name,
            context: p.roleOrContext || '',
            dates: p.dates,
            summary: p.description || '',
          })),
          education: (profile?.education || []).map((ed) => ({
            degree: ed.degree,
            institution: ed.institution,
            dates: ed.dates,
            details: ed.details,
          })),
        },
        coverLetter: {
          date: new Date().toLocaleDateString('en-IN', { year: 'numeric', month: 'long', day: 'numeric' }),
          recipientLine: `Hiring Team, ${cleanCompany}`,
          salutation: `Dear ${cleanCompany} Hiring Team,`,
          opening: `I am writing to express my interest in entry-level ${cleanRole} opportunities at ${cleanCompany}.`,
          bodyParagraphs: [
            `With hands-on skills in ${topSkills}, I am eager to support your customers and operations team with reliability and care.`,
          ],
          closing: 'Thank you for your time and consideration. I look forward to hearing from you.',
          signOff: `Warm regards,\n${name}`,
        },
        tailoringNotes: [`Direct office outreach for ${cleanCompany}`],
        revisionCount: 1,
        generatedAt: new Date().toISOString(),
      };

      await pipelineApi.sendEmail({
        to: row.hrEmail,
        replyTo: profile?.email || undefined,
        subject: `Application for ${cleanRole} — ${name}`,
        customMessage,
        attachCv: true,
        attachCoverLetter: false,
        jobTitle: cleanRole,
        company: cleanCompany,
        tailoredPackage,
      });

      setEmailSentIds((prev) => ({ ...prev, [row.id]: true }));
      updateCallStatus(row.id, 'Email Sent');
      toggleMapsDone(row.id, true);
    } catch (err: any) {
      setMapsError(err?.message || `Failed to send email to ${row.hrEmail}`);
    } finally {
      setEmailSendingId(null);
    }
  };

  const handleCopyScript = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedFieldId(key);
      setTimeout(() => setCopiedFieldId((curr) => (curr === key ? null : curr)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const filteredMapsRows = useMemo(() => {
    const q = mapsSearchFilter.trim().toLowerCase();
    if (!q) return mapsRows;
    return mapsRows.filter(
      (r) =>
        r.company.toLowerCase().includes(q) ||
        r.zoneLabel.toLowerCase().includes(q) ||
        r.address.toLowerCase().includes(q) ||
        (r.phone || '').toLowerCase().includes(q) ||
        (r.hrEmail || '').toLowerCase().includes(q)
    );
  }, [mapsRows, mapsSearchFilter]);

  const hasAnythingToClear =
    queuedJobs.length > 0 ||
    otherSavedJobs.length > 0 ||
    flaggedJobs.length > 0 ||
    activityLog.length > 0 ||
    Object.keys(jobOutcomes).length > 0;

  async function handleConfirmClearAll() {
    if (isAutoApplying || clearingAll) return;
    setClearingAll(true);
    try {
      await onClearAll();
      setConfirmClearAll(false);
    } finally {
      setClearingAll(false);
    }
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E4E4E7] pb-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#18181B]">Apply Queue</h1>
          <p className="text-sm text-[#52525B] mt-1">
            Jobs waiting to be submitted. You can queue additional jobs into an active run anytime without waiting.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {hasAnythingToClear && (
            confirmClearAll ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={isAutoApplying || clearingAll}
                  onClick={() => void handleConfirmClearAll()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-md disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  {clearingAll ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="w-3.5 h-3.5" />
                  )}
                  Confirm Clear All
                </button>
                <button
                  type="button"
                  disabled={clearingAll}
                  onClick={() => setConfirmClearAll(false)}
                  className="px-2.5 py-2 text-xs font-medium text-[#52525B] hover:text-[#18181B] border border-[#E4E4E7] rounded-md bg-white disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={isAutoApplying || clearingAll}
                onClick={() => setConfirmClearAll(true)}
                title="Clear queue, unapplied saved jobs, and run history while keeping Follow-Ups & Interviews"
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#B91C1C] hover:bg-[#FEF2F2] border border-[#E4E4E7] rounded-md bg-white disabled:opacity-45 whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear All
              </button>
            )
          )}
          {queuedJobs.length > 0 && (
            <button
              type="button"
              disabled={isAutoApplying || clearingAll}
              onClick={() => void onClearQueue()}
              className="px-3 py-2 text-xs font-medium text-[#52525B] hover:text-[#18181B] border border-[#E4E4E7] rounded-md bg-white disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              Clear Queue
            </button>
          )}
          <button
            type="button"
            disabled={
              queuedJobs.length === 0 ||
              (!isAutoApplying && selectedQueuedJobs.length === 0) ||
              (isAutoApplying && unqueuedForActiveRun.length === 0)
            }
            onClick={() =>
              onStartAutoApplyAll(isAutoApplying ? unqueuedForActiveRun : selectedQueuedJobs)
            }
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
          >
            {isAutoApplying && unqueuedForActiveRun.length === 0 ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            {isAutoApplying
              ? unqueuedForActiveRun.length > 0
                ? `+ Queue Remaining (${unqueuedForActiveRun.length})`
                : 'All Queued & Running...'
              : selectedQueuedJobs.length === queuedJobs.length
                ? `Auto-Apply All (${queuedJobs.length})`
                : `Auto-Apply Selected (${selectedQueuedJobs.length})`}
          </button>
        </div>
      </div>

      {/* Sub-navigation: Portal Auto-Apply vs Manual Call & Email (Google Maps) */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#E4E4E7] pb-3">
        <button
          type="button"
          onClick={() => setQueueTab('portal')}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md transition-colors ${
            queueTab === 'portal'
              ? 'bg-[#0F172A] text-white'
              : 'bg-white text-[#52525B] border border-[#E4E4E7] hover:text-[#18181B]'
          }`}
        >
          <Play className="w-3.5 h-3.5" />
          Portal Auto-Apply ({queuedJobs.length})
        </button>
        <button
          type="button"
          onClick={() => setQueueTab('maps_manual')}
          className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md transition-colors ${
            queueTab === 'maps_manual'
              ? 'bg-[#0F172A] text-white'
              : 'bg-white text-[#52525B] border border-[#E4E4E7] hover:text-[#18181B]'
          }`}
        >
          <Phone className="w-3.5 h-3.5" />
          Manual Call &amp; Email — Google Maps ({mapsRows.length})
        </button>
      </div>

      {queueTab === 'maps_manual' ? (
        <div className="space-y-4">
          <div className="bg-white border border-[#E4E4E7] rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-[#18181B]">
                Google Maps Manual Outreach (Separate from Portal Auto-Apply)
              </div>
              <p className="text-xs text-[#52525B]">
                Direct phone calling, WhatsApp, intro emails, and CV-tailored statement-based Call Prep scripts for verified Kolkata offices.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={mapsSearchFilter}
                  onChange={(e) => setMapsSearchFilter(e.target.value)}
                  placeholder="Filter company, zone, phone..."
                  className="pl-8 pr-3 py-1.5 text-xs bg-white border border-[#E4E4E7] rounded-md text-[#18181B] w-52"
                />
              </div>
              {profile?.rawCvText?.trim() && (
                <button
                  type="button"
                  onClick={handleDownloadOriginalCv}
                  title="Download your original CV to attach in WhatsApp"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
                >
                  <Download className="w-3.5 h-3.5" />
                  CV File
                </button>
              )}
              <div className="inline-flex items-center rounded-md border border-[#E4E4E7] bg-white overflow-hidden">
                <button
                  type="button"
                  onClick={() => setMapsViewMode('grid')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium ${
                    mapsViewMode === 'grid'
                      ? 'bg-[#0F172A] text-white'
                      : 'text-[#52525B] hover:text-[#18181B]'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  Excel Grid
                </button>
                <button
                  type="button"
                  onClick={() => setMapsViewMode('list')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium ${
                    mapsViewMode === 'list'
                      ? 'bg-[#0F172A] text-white'
                      : 'text-[#52525B] hover:text-[#18181B]'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                  Cards
                </button>
              </div>
              <button
                type="button"
                onClick={() => void loadMapsOffices()}
                disabled={mapsLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${mapsLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>
          </div>

          {mapsError && (
            <div className="bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] rounded-lg px-4 py-2.5 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{mapsError}</span>
            </div>
          )}

          {filteredMapsRows.length === 0 ? (
            <div className="bg-white border border-[#E4E4E7] rounded-lg p-8 text-center space-y-2">
              <MapPin className="w-6 h-6 text-[#71717A] mx-auto" />
              <div className="text-sm font-medium text-[#18181B]">No Google Maps offices queued yet</div>
              <p className="text-xs text-[#52525B]">
                Run the Live Kolkata Hub Scraper under Find Jobs → Google Maps to populate verified offices here.
              </p>
              <button
                type="button"
                onClick={onGoDiscover}
                className="mt-2 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B]"
              >
                Go to Find Jobs
              </button>
            </div>
          ) : mapsViewMode === 'grid' ? (
            <div className="bg-white border border-[#E4E4E7] rounded-lg overflow-hidden">
              <div className="px-4 py-2.5 border-b border-[#E4E4E7] flex flex-wrap items-center justify-between gap-2 text-xs text-[#52525B]">
                <span>
                  Progress:{' '}
                  <strong className="text-[#18181B]">
                    {filteredMapsRows.filter((r) => mapsDoneByRowId[r.id]).length}/{filteredMapsRows.length}
                  </strong>{' '}
                  completed (tick ✓ to track outreach)
                </span>
                <span className="text-[11px] text-[#71717A]">
                  WhatsApp opens with your pre-filled intro; attach your CV file in chat.
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#F8F9FA] border-b border-[#E4E4E7] text-[#52525B]">
                      <th className="py-2.5 px-3 font-semibold w-10 text-center">✓</th>
                      <th className="py-2.5 px-2 font-semibold w-10">#</th>
                      <th className="py-2.5 px-3 font-semibold min-w-[200px]">Company &amp; Zone</th>
                      <th className="py-2.5 px-3 font-semibold min-w-[130px]">Phone</th>
                      <th className="py-2.5 px-3 font-semibold min-w-[160px]">HR Email</th>
                      <th className="py-2.5 px-3 font-semibold min-w-[150px]">Status</th>
                      <th className="py-2.5 px-3 font-semibold min-w-[290px]">Outreach Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E4E4E7]">
                    {filteredMapsRows.map((row, idx) => {
                      const prep = callPrepByRowId[row.id];
                      const isPrepOpen = Boolean(prep && expandedPrepIds[row.id]);
                      const isDone = Boolean(mapsDoneByRowId[row.id]);
                      const currentStatus = callStatusByRowId[row.id] || 'Ready to Call';
                      const cleanDigits = (row.phone || '').replace(/[^\d+]/g, '');
                      const waNumber = normalizeWhatsAppPhone(row.phone);
                      const isMobileBrowser =
                        typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
                      const waHref = waNumber
                        ? isMobileBrowser
                          ? `whatsapp://send?phone=${waNumber}&text=${encodeURIComponent(buildWhatsAppIntro(row))}`
                          : `https://web.whatsapp.com/send?phone=${waNumber}&text=${encodeURIComponent(buildWhatsAppIntro(row))}`
                        : '';

                      return (
                        <React.Fragment key={row.id}>
                          <tr className={`hover:bg-[#F8F9FA] transition-colors ${isDone ? 'opacity-80' : ''}`}>
                            <td className="py-2.5 px-3 text-center align-top">
                              <input
                                type="checkbox"
                                checked={isDone}
                                onChange={() => toggleMapsDone(row.id)}
                                title="Mark outreach completed"
                                className="w-4 h-4 accent-[#15803D] cursor-pointer mt-0.5"
                              />
                            </td>
                            <td className="py-2.5 px-2 font-mono text-[#71717A] align-top">
                              {idx + 1}
                            </td>
                            <td className="py-2.5 px-3 align-top space-y-0.5">
                              <div className={`font-semibold text-[#18181B] ${isDone ? 'line-through' : ''}`}>
                                {row.company}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#52525B]">
                                <span>{row.zoneLabel}</span>
                                {row.verificationBadge && (
                                  <span className="px-1.5 py-0.5 rounded bg-[#ECFDF5] text-[#15803D] font-medium">
                                    {row.verificationBadge}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[#18181B] align-top whitespace-nowrap">
                              {row.phone || '—'}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[#18181B] align-top break-all">
                              {row.hrEmail || '—'}
                            </td>
                            <td className="py-2.5 px-3 align-top">
                              <select
                                value={currentStatus}
                                onChange={(e) => updateCallStatus(row.id, e.target.value)}
                                className="px-2 py-1 text-xs bg-white border border-[#E4E4E7] rounded text-[#18181B] w-full"
                              >
                                <option value="Ready to Call">Ready to Call</option>
                                <option value="Called — No Answer">Called — No Answer</option>
                                <option value="Called — Follow Up">Called — Follow Up</option>
                                <option value="Email Sent">Email Sent</option>
                                <option value="Interview Scheduled">Interview Scheduled</option>
                                <option value="Not Interested">Not Interested</option>
                              </select>
                            </td>
                            <td className="py-2.5 px-3 align-top">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {row.phone && (
                                  <a
                                    href={`tel:${cleanDigits}`}
                                    onClick={(e) => {
                                      if (window.CadenceAndroid?.dial) {
                                        e.preventDefault();
                                        window.CadenceAndroid.dial(cleanDigits);
                                      }
                                      updateCallStatus(row.id, 'Called — Follow Up');
                                      toggleMapsDone(row.id, true);
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-white bg-[#15803D] hover:bg-[#166534] rounded"
                                  >
                                    <Phone className="w-3 h-3" />
                                    Call
                                  </a>
                                )}
                                {waHref && (
                                  <a
                                    href={waHref}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={(e) => {
                                      if (window.CadenceAndroid?.shareWhatsAppWithCv) {
                                        e.preventDefault();
                                        window.CadenceAndroid.shareWhatsAppWithCv(
                                          row.phone || '',
                                          cleanCompanyDisplay(row.company),
                                          row.zoneLabel || '',
                                          buildWhatsAppIntro(row)
                                        );
                                      }
                                      toggleMapsDone(row.id, true);
                                    }}
                                    title="Open WhatsApp with pre-filled intro"
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#15803D] bg-[#ECFDF5] border border-[#BBF7D0] hover:bg-[#DCFCE7] rounded"
                                  >
                                    WhatsApp
                                  </a>
                                )}
                                {row.hrEmail && (
                                  <button
                                    type="button"
                                    disabled={emailSendingId === row.id}
                                    onClick={() => void handleSendMapsIntroEmail(row)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] rounded disabled:opacity-50"
                                  >
                                    {emailSendingId === row.id ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <Mail className="w-3 h-3" />
                                    )}
                                    {emailSentIds[row.id] ? 'Emailed' : 'Email'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={prepLoadingId === row.id}
                                  onClick={() => {
                                    if (prep) {
                                      setExpandedPrepIds((prev) => ({ ...prev, [row.id]: !prev[row.id] }));
                                    } else {
                                      void requestCallPrep(row);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[#18181B] bg-white border border-[#E4E4E7] hover:bg-[#F8F9FA] rounded disabled:opacity-50"
                                >
                                  {prepLoadingId === row.id ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Sparkles className="w-3 h-3 text-[#7C3AED]" />
                                  )}
                                  {isPrepOpen ? 'Hide Prep' : prep ? 'Show Prep' : 'Call Prep'}
                                </button>
                              </div>
                            </td>
                          </tr>
                          {isPrepOpen && prep && (
                            <tr className="bg-[#F8F9FA]">
                              <td colSpan={7} className="p-3 border-t border-[#E4E4E7]">
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                  <div className="bg-white border border-[#E4E4E7] rounded-md p-3 space-y-1.5">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-[11px] font-semibold uppercase tracking-wide text-[#52525B]">
                                        1. Call Intro (Statement)
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => void handleCopyScript(`${row.id}-intro`, prep.callIntro)}
                                        className="inline-flex items-center gap-1 text-[11px] text-[#52525B] hover:text-[#18181B]"
                                      >
                                        {copiedFieldId === `${row.id}-intro` ? (
                                          <Check className="w-3 h-3 text-[#15803D]" />
                                        ) : (
                                          <Copy className="w-3 h-3" />
                                        )}
                                        Copy
                                      </button>
                                    </div>
                                    <p className="text-xs text-[#18181B] leading-relaxed">{prep.callIntro}</p>
                                  </div>
                                  <div className="bg-white border border-[#E4E4E7] rounded-md p-3 space-y-1.5">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-[11px] font-semibold uppercase tracking-wide text-[#52525B]">
                                        2. Direct Ask (From CV)
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => void handleCopyScript(`${row.id}-ask`, prep.directAsk)}
                                        className="inline-flex items-center gap-1 text-[11px] text-[#52525B] hover:text-[#18181B]"
                                      >
                                        {copiedFieldId === `${row.id}-ask` ? (
                                          <Check className="w-3 h-3 text-[#15803D]" />
                                        ) : (
                                          <Copy className="w-3 h-3" />
                                        )}
                                        Copy
                                      </button>
                                    </div>
                                    <p className="text-xs text-[#18181B] leading-relaxed">{prep.directAsk}</p>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredMapsRows.map((row) => {
                const prep = callPrepByRowId[row.id];
                const isDone = Boolean(mapsDoneByRowId[row.id]);
                const currentStatus = callStatusByRowId[row.id] || 'Ready to Call';
                const cleanDigits = (row.phone || '').replace(/[^\d+]/g, '');
                const waNumber = normalizeWhatsAppPhone(row.phone);
                const isMobileBrowser =
                  typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
                const waHref = waNumber
                  ? isMobileBrowser
                    ? `whatsapp://send?phone=${waNumber}&text=${encodeURIComponent(buildWhatsAppIntro(row))}`
                    : `https://web.whatsapp.com/send?phone=${waNumber}&text=${encodeURIComponent(buildWhatsAppIntro(row))}`
                  : '';

                return (
                  <div
                    key={row.id}
                    className="bg-white border border-[#E4E4E7] rounded-lg p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-[#18181B]">{row.company}</h3>
                          <span className="px-2 py-0.5 text-[11px] font-medium rounded bg-[#F4F4F5] text-[#52525B]">
                            {row.zoneLabel}
                          </span>
                          {row.verificationBadge && (
                            <span className="px-2 py-0.5 text-[11px] font-medium rounded bg-[#ECFDF5] text-[#15803D]">
                              {row.verificationBadge}
                            </span>
                          )}
                          {typeof row.rating === 'number' && (
                            <span className="text-[11px] text-[#71717A] font-mono">
                              ★ {row.rating.toFixed(1)} ({row.reviewCount ?? 0})
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[#52525B]">{row.address}</p>
                        <div className="flex flex-wrap items-center gap-3 text-xs text-[#71717A]">
                          {row.phone && <span className="font-mono text-[#18181B]">{row.phone}</span>}
                          {row.hrEmail && <span className="font-mono text-[#0F172A]">{row.hrEmail}</span>}
                          {row.website && (
                            <a
                              href={row.website.startsWith('http') ? row.website : `https://${row.website}`}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[#0284C7] hover:underline"
                            >
                              Website <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                          {row.mapsUrl && (
                            <a
                              href={row.mapsUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[#52525B] hover:underline"
                            >
                              Maps <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <select
                          value={currentStatus}
                          onChange={(e) => updateCallStatus(row.id, e.target.value)}
                          className="px-2.5 py-1.5 text-xs bg-white border border-[#E4E4E7] rounded-md text-[#18181B]"
                        >
                          <option value="Ready to Call">Ready to Call</option>
                          <option value="Called — No Answer">Called — No Answer</option>
                          <option value="Called — Follow Up">Called — Follow Up</option>
                          <option value="Email Sent">Email Sent</option>
                          <option value="Interview Scheduled">Interview Scheduled</option>
                          <option value="Not Interested">Not Interested</option>
                        </select>

                        {row.phone && (
                          <a
                            href={`tel:${cleanDigits}`}
                            onClick={(e) => {
                              if (window.CadenceAndroid?.dial) {
                                e.preventDefault();
                                window.CadenceAndroid.dial(cleanDigits);
                              }
                              updateCallStatus(row.id, 'Called — Follow Up');
                              toggleMapsDone(row.id, true);
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#15803D] hover:bg-[#166534] rounded-md"
                          >
                            <Phone className="w-3.5 h-3.5" />
                            Call
                          </a>
                        )}

                        {waHref && (
                          <a
                            href={waHref}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => {
                              if (window.CadenceAndroid?.shareWhatsAppWithCv) {
                                e.preventDefault();
                                window.CadenceAndroid.shareWhatsAppWithCv(
                                  row.phone || '',
                                  cleanCompanyDisplay(row.company),
                                  row.zoneLabel || '',
                                  buildWhatsAppIntro(row)
                                );
                              }
                              toggleMapsDone(row.id, true);
                            }}
                            title="Open WhatsApp with pre-filled intro"
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#15803D] bg-[#ECFDF5] border border-[#BBF7D0] hover:bg-[#DCFCE7] rounded-md"
                          >
                            WhatsApp
                          </a>
                        )}

                        {row.hrEmail && (
                          <button
                            type="button"
                            disabled={emailSendingId === row.id}
                            onClick={() => void handleSendMapsIntroEmail(row)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] rounded-md disabled:opacity-50"
                          >
                            {emailSendingId === row.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Mail className="w-3.5 h-3.5" />
                            )}
                            {emailSentIds[row.id] ? 'Intro Email Sent' : 'Send Intro Email'}
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={prepLoadingId === row.id}
                          onClick={() => void requestCallPrep(row)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] hover:bg-[#F8F9FA] rounded-md disabled:opacity-50"
                        >
                          {prepLoadingId === row.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Sparkles className="w-3.5 h-3.5 text-[#7C3AED]" />
                          )}
                          {prep ? 'Call Prep Ready' : 'Create Call Prep'}
                        </button>
                      </div>
                    </div>

                    {prep && (
                      <div className="border-t border-[#E4E4E7] pt-3 grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="bg-[#F8F9FA] border border-[#E4E4E7] rounded-md p-3 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#52525B]">
                              1. Call Intro (Statement)
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleCopyScript(`${row.id}-intro`, prep.callIntro)}
                              className="inline-flex items-center gap-1 text-[11px] text-[#52525B] hover:text-[#18181B]"
                            >
                              {copiedFieldId === `${row.id}-intro` ? (
                                <Check className="w-3 h-3 text-[#15803D]" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              Copy
                            </button>
                          </div>
                          <p className="text-xs text-[#18181B] leading-relaxed">{prep.callIntro}</p>
                        </div>

                        <div className="bg-[#F8F9FA] border border-[#E4E4E7] rounded-md p-3 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#52525B]">
                              2. Direct Ask (From CV)
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleCopyScript(`${row.id}-ask`, prep.directAsk)}
                              className="inline-flex items-center gap-1 text-[11px] text-[#52525B] hover:text-[#18181B]"
                            >
                              {copiedFieldId === `${row.id}-ask` ? (
                                <Check className="w-3 h-3 text-[#15803D]" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              Copy
                            </button>
                          </div>
                          <p className="text-xs text-[#18181B] leading-relaxed">{prep.directAsk}</p>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <>
      {/* Gentle CV readiness prompt */}
      {!profileReady && (
        <div className="bg-white border border-[#B45309]/30 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-[#18181B]">
            <span className="font-semibold text-[#B45309]">Add your CV first:</span> Upload or paste your CV so A&amp;I can tailor your resume and answer portal questions accurately.
          </div>
          <button
            type="button"
            onClick={onGoProfile}
            className="px-3 py-1.5 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B]"
          >
            Set Up Profile &amp; CV
          </button>
        </div>
      )}

      {/* Tailored Last Run Summary Report */}
      {lastRunReport && !isAutoApplying && (
        <section className="bg-white border border-[#E4E4E7] rounded-lg overflow-hidden">
          <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="text-xs font-semibold text-[#18181B]">Last Run Summary Report</div>
              <div className="text-xs text-[#52525B]">{lastRunReport.summaryHeadline}</div>
            </div>
            <div className="flex items-center gap-3 text-xs font-mono tabular-nums text-[#71717A] shrink-0">
              <span>{lastRunReport.portalConfirmedCount} portal</span>
              <span aria-hidden="true">·</span>
              <span>{lastRunReport.emailSentCount} email</span>
              <span aria-hidden="true">·</span>
              <span>{lastRunReport.qualificationSkippedCount + lastRunReport.suspicionSkippedCount} skipped</span>
              <button
                type="button"
                onClick={() => setReportOpen((v) => !v)}
                className="inline-flex items-center gap-1 font-sans text-xs font-medium text-[#18181B] hover:underline"
              >
                {reportOpen ? (
                  <>
                    Hide <ChevronUp className="w-3.5 h-3.5" />
                  </>
                ) : (
                  <>
                    Details <ChevronDown className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            </div>
          </div>

          {reportOpen && lastRunReport.items.length > 0 && (
            <div className="border-t border-[#E4E4E7] divide-y divide-[#E4E4E7] max-h-60 overflow-y-auto">
              {lastRunReport.items.map((item, idx) => {
                const badge = formatReportOutcomeLabel(item.outcome);
                return (
                  <div
                    key={`${item.jobId}-${idx}`}
                    className="px-4 py-2.5 flex flex-wrap items-start justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[#18181B]">{item.company}</span>
                        <span className="text-[#71717A] truncate">{item.title}</span>
                        <span className={`font-medium ${badge.cls}`}>· {badge.label}</span>
                      </div>
                      <p className="text-[11px] text-[#52525B] break-words">
                        {item.qualificationCheck} — {item.actionsTaken}
                      </p>
                    </div>
                    <span className="text-[11px] font-mono text-[#71717A] shrink-0">
                      {item.portal || 'Portal'}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Persistent Verified Submission & Notification Log */}
      {activityLog.length > 0 && (
        <section className="bg-white border border-[#E4E4E7] rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 border-b border-[#E4E4E7] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#18181B]">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#15803D]" />
              <span>Verified Application Log ({activityLog.length})</span>
            </div>
            <button
              type="button"
              onClick={onClearActivityLog}
              className="text-[11px] text-[#71717A] hover:text-[#18181B]"
            >
              Clear Log
            </button>
          </div>
          <div className="divide-y divide-[#E4E4E7] max-h-52 overflow-y-auto">
            {activityLog.slice(0, 10).map((entry) => {
              const badge =
                entry.status === 'portal_and_email'
                  ? { label: 'Portal Confirmed + HR Email Sent', cls: 'text-[#15803D]' }
                  : entry.status === 'portal_only'
                    ? { label: 'Portal Confirmed', cls: 'text-[#15803D]' }
                    : entry.status === 'email_only'
                      ? { label: 'HR Email Sent (Portal Bypassed)', cls: 'text-[#B45309]' }
                      : entry.status === 'flagged'
                        ? { label: 'Flagged for Manual Check', cls: 'text-[#B45309]' }
                        : entry.status === 'qualification_skipped'
                          ? { label: 'Skipped — Experience Mismatch', cls: 'text-[#B45309]' }
                          : entry.status === 'suspicion_skipped'
                            ? { label: 'Skipped — Safety/Suspicion Notice', cls: 'text-[#B45309]' }
                            : entry.status === 'auto_removed'
                              ? { label: 'Auto-Removed by Master Agent', cls: 'text-[#52525B]' }
                              : entry.status === 'skipped'
                                ? { label: 'Skipped', cls: 'text-[#71717A]' }
                                : { label: 'Not Applied — Needs Attention', cls: 'text-[#B91C1C]' };

              return (
                <div
                  key={entry.id}
                  className="px-4 py-2.5 flex flex-wrap items-start justify-between gap-2 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[#18181B]">{entry.company}</span>
                      <span className="text-[#71717A] truncate">{entry.title}</span>
                      <span className={`font-medium ${badge.cls}`}>· {badge.label}</span>
                    </div>
                    <p className="text-[11px] text-[#52525B] break-words">{entry.message}</p>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] font-mono text-[#71717A] shrink-0">
                    {entry.emailSent && entry.toEmail && (
                      <span className="inline-flex items-center gap-1 text-[#15803D]">
                        <Mail className="w-3 h-3" />
                        {entry.toEmail}
                      </span>
                    )}
                    <span>{entry.timestamp}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Main Queue List */}
      {queuedJobs.length === 0 ? (
        <div className="bg-white border border-[#E4E4E7] rounded-lg p-10 text-center space-y-3">
          <div className="text-base font-semibold text-[#18181B]">Your Apply Queue is empty</div>
          <p className="text-sm text-[#52525B] max-w-md mx-auto">
            Find fresh jobs matched to your CV and add them here. Once queued, click Auto-Apply All and watch live as A&amp;I verifies each submission.
          </p>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-2.5">
            {onRunMasterAutopilot && (
              <button
                type="button"
                disabled={isAutoApplying || autopilotBusy}
                onClick={onRunMasterAutopilot}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-45"
              >
                {autopilotBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                {autopilotBusy ? 'Master Autopilot Finding Jobs...' : 'Run Master Autopilot'}
              </button>
            )}
            <button
              type="button"
              onClick={onGoDiscover}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-[#18181B] border border-[#E4E4E7] hover:bg-[#F8F9FA] rounded-md"
            >
              <Search className="w-3.5 h-3.5" />
              Find Fresh Jobs
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-[#52525B]">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setAllPortalJobSelection(selectedQueuedJobs.length < queuedJobs.length)}
                className="font-medium text-[#18181B] hover:underline"
              >
                {selectedQueuedJobs.length < queuedJobs.length ? 'Tick All' : 'Untick All'}
              </button>
              <span>
                {selectedQueuedJobs.length} of {queuedJobs.length} ticked for Auto-Apply
              </span>
            </div>
          </div>
          {queuedJobs.map((job, idx) => {
            const isSelected = portalSelection[job.id] !== false;
            const isActive = isAutoApplying && activeJobId === job.id;
            const runPosition = queuedRunIds.indexOf(job.id);
            const isQueuedNext = isAutoApplying && !isActive && runPosition >= 0;
            const rec = followUpRecords[job.id];
            const sourceName = getSourceHost(job.sourceUrl);
            const metaParts = [
              job.company,
              job.location || 'India',
              sourceName,
              job.compensation && job.compensation !== 'Not disclosed' ? job.compensation : null,
            ].filter(Boolean);

            return (
              <div
                key={job.id}
                className={`bg-white border rounded-lg p-4 sm:p-5 transition-colors ${
                  isActive
                    ? 'border-[#0F172A]'
                    : isQueuedNext
                      ? 'border-[#15803D]/40'
                      : 'border-[#E4E4E7]'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => togglePortalJobSelection(job.id)}
                        title="Tick to include in Auto-Apply"
                        className="w-4 h-4 accent-[#0F172A] cursor-pointer shrink-0"
                      />
                      <span className="text-xs font-mono tabular-nums text-[#71717A]">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <h2 className="text-sm font-semibold text-[#18181B] truncate">{job.title}</h2>
                    </div>

                    <div className="text-xs text-[#52525B] flex flex-wrap items-center gap-x-2 gap-y-1">
                      {metaParts.map((part, i) => (
                        <React.Fragment key={i}>
                          {i > 0 && <span className="text-[#D4D4D8]" aria-hidden="true">·</span>}
                          <span>{part}</span>
                        </React.Fragment>
                      ))}
                    </div>

                    <div className="text-xs text-[#71717A] flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className={job.tailoredPackage ? 'text-[#15803D] font-medium' : ''}>
                        {job.tailoredPackage ? 'Tailored CV Ready' : 'CV will be tailored on apply'}
                      </span>
                      <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                      <span>
                        {rec?.portalApplied
                          ? 'Step 1 Done (Portal Confirmed)'
                          : 'Step 1: Portal Apply'}
                      </span>
                      <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                      <span className={job.contactEmail ? 'text-[#15803D] font-medium' : ''}>
                        {job.contactEmail ? `Step 2: Email ${job.contactEmail}` : 'Step 2: Auto-find HR Email'}
                      </span>
                    </div>

                    {isActive && (
                      <div className="pt-1 flex flex-wrap items-center gap-2 text-xs font-medium text-[#0F172A]">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>
                          {activePhase === 'otp_needed'
                            ? 'Action needed on live Chromium screen...'
                            : activePhase === 'sending_email'
                              ? 'Sending tailored CV & Cover Letter to HR...'
                              : activePhase === 'finding_email'
                                ? 'Finding HR email...'
                                : 'Submitting application in live Chromium...'}
                        </span>
                        <button
                          type="button"
                          onClick={onOpenLiveView}
                          className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium border border-[#E4E4E7] rounded hover:bg-[#F8F9FA]"
                        >
                          <Eye className="w-3 h-3" />
                          Watch Live
                        </button>
                      </div>
                    )}

                    {isQueuedNext && (
                      <div className="pt-1 flex items-center gap-2 text-xs font-medium text-[#15803D]">
                        <Clock className="w-3.5 h-3.5" />
                        <span>Queued Next (#{runPosition + 1} in active Auto-Apply run)</span>
                        <button
                          type="button"
                          onClick={() => onCancelQueuedRunJob(job.id)}
                          className="text-[11px] text-[#71717A] hover:text-[#B91C1C] underline"
                        >
                          Cancel
                        </button>
                      </div>
                    )}

                    {!isActive && !isQueuedNext && jobOutcomes[job.id] && (
                      <div
                        className={`pt-1 flex items-center gap-1.5 text-xs ${
                          jobOutcomes[job.id].status === 'failed'
                            ? 'text-[#B91C1C]'
                            : jobOutcomes[job.id].status === 'applied'
                              ? 'text-[#15803D]'
                              : jobOutcomes[job.id].status === 'qualification_skipped' ||
                                  jobOutcomes[job.id].status === 'suspicion_skipped'
                                ? 'text-[#B45309]'
                                : 'text-[#71717A]'
                        }`}
                      >
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>{jobOutcomes[job.id].reason}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isActive ? (
                      <button
                        type="button"
                        onClick={onOpenLiveView}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Watch Live
                      </button>
                    ) : isQueuedNext ? (
                      <button
                        type="button"
                        onClick={() => onCancelQueuedRunJob(job.id)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-[#15803D] border border-[#15803D]/40 rounded-md hover:bg-[#F8F9FA]"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        Queued Next
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onStartAutoApplyOne(job)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md"
                      >
                        <Play className="w-3.5 h-3.5" />
                        {isAutoApplying ? 'Queue Auto-Apply' : 'Auto-Apply'}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onOpenJob(job.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      CV &amp; Letter
                    </button>
                    <button
                      type="button"
                      disabled={isActive}
                      onClick={() => void onMarkAppliedManual(job)}
                      title="Already applied? Move directly to Follow-Ups"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#15803D] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Mark Applied
                    </button>
                    {job.sourceUrl && (
                      <a
                        href={job.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open original job posting"
                        className="p-1.5 text-[#71717A] hover:text-[#18181B] border border-[#E4E4E7] rounded-md"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                    <button
                      type="button"
                      disabled={isActive}
                      onClick={() => void onRemoveFromQueue(job.id)}
                      title="Remove from queue"
                      className="p-1.5 text-[#71717A] hover:text-[#B91C1C] border border-[#E4E4E7] rounded-md disabled:opacity-45"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Flagged for Manual Check (Hands-Free Errors / External Websites / Captchas) */}
      {flaggedJobs.length > 0 && (
        <section className="bg-white border border-[#B45309]/40 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#E4E4E7] flex flex-wrap items-center justify-between gap-2 bg-[#FEF3C7]/40 dark:bg-[#451A03]/30">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#18181B]">
              <Flag className="w-3.5 h-3.5 text-[#B45309]" />
              <span>Flagged for Manual Check ({flaggedJobs.length})</span>
              <span className="font-normal text-[#52525B] hidden sm:inline">
                · Auto-Apply skipped past these automatically so your queue kept running.
              </span>
            </div>
            {onClearFlaggedJobs && (
              <button
                type="button"
                onClick={() => void onClearFlaggedJobs()}
                className="text-[11px] text-[#71717A] hover:text-[#18181B]"
              >
                Clear Flagged
              </button>
            )}
          </div>

          <div className="divide-y divide-[#E4E4E7]">
            {flaggedJobs.map((item) => {
              const shotOpen = expandedShotId === item.id;
              return (
                <div key={item.id} className="px-4 py-3.5 space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[#18181B]">{item.company}</span>
                        <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                        <span className="text-xs font-medium text-[#52525B] truncate">{item.title}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#71717A]">
                        <span>{item.portal || getSourceHost(item.sourceUrl)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.location || 'India'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">
                          {new Date(item.flaggedAt).toLocaleString('en-IN', {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <p className="text-xs text-[#B45309] break-words">{item.reason}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {item.sourceUrl && (
                        <a
                          href={item.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Open Job Link
                        </a>
                      )}
                      {item.screenshotDataUrl && (
                        <button
                          type="button"
                          onClick={() => setExpandedShotId(shotOpen ? null : item.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          {shotOpen ? 'Hide Capture' : 'Capture'}
                        </button>
                      )}
                      {onRetryFlaggedJob && (
                        <button
                          type="button"
                          disabled={isAutoApplying}
                          onClick={() => void onRetryFlaggedJob(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-45"
                        >
                          <Play className="w-3 h-3" />
                          Retry
                        </button>
                      )}
                      {onMarkFlaggedApplied && (
                        <button
                          type="button"
                          onClick={() => void onMarkFlaggedApplied(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#15803D] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Mark Applied
                        </button>
                      )}
                      {onDismissFlaggedJob && (
                        <button
                          type="button"
                          onClick={() => void onDismissFlaggedJob(item.id)}
                          title="Dismiss flagged job"
                          className="p-1.5 text-[#71717A] hover:text-[#B91C1C] border border-[#E4E4E7] rounded-md"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {shotOpen && item.screenshotDataUrl && (
                    <div className="pt-1">
                      <img
                        src={item.screenshotDataUrl}
                        alt={`Last browser capture for ${item.company}`}
                        className="max-h-64 rounded border border-[#E4E4E7] object-contain bg-[#0B111C]"
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Saved Jobs Not Yet in Queue */}
      {otherSavedJobs.length > 0 && (
        <section className="pt-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#18181B]">
                Saved Jobs Ready to Queue ({otherSavedJobs.length})
              </h2>
              <p className="text-xs text-[#71717A]">
                Roles you saved earlier that are not in the auto-apply queue yet.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void Promise.all(otherSavedJobs.map((j) => onDeleteJob(j)));
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#B91C1C] border border-[#B91C1C]/30 rounded-md bg-white hover:bg-[#FEF2F2]"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear All
              </button>
              <button
                type="button"
                onClick={() => void onAddToQueue(otherSavedJobs.map((j) => j.id))}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md bg-white hover:bg-[#F8F9FA]"
              >
                <Plus className="w-3.5 h-3.5" />
                Queue All ({otherSavedJobs.length})
              </button>
            </div>
          </div>

          <div className="bg-white border border-[#E4E4E7] rounded-lg divide-y divide-[#E4E4E7]">
            {otherSavedJobs.map((job) => (
              <div
                key={job.id}
                className="px-4 py-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[#18181B] truncate">{job.title}</div>
                  <div className="text-xs text-[#71717A] truncate">
                    {job.company} · {job.location || 'India'} · {getSourceHost(job.sourceUrl)}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void onAddToQueue([job.id])}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add to Queue
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenJob(job.id)}
                    className="px-2.5 py-1.5 text-xs font-medium text-[#52525B] hover:text-[#18181B] border border-[#E4E4E7] rounded-md"
                  >
                    Open
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDeleteJob(job)}
                    title="Delete saved job"
                    className="p-1.5 text-[#71717A] hover:text-[#B91C1C]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
        </>
      )}
    </div>
  );
};
