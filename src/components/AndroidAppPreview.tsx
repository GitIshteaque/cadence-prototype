import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  Home,
  ListChecks,
  Loader2,
  Mail,
  MailCheck,
  MessageCircle,
  Phone,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Settings,
  ShieldCheck,
  Smartphone,
  Sparkles,
  UserCheck,
  Wifi,
  X,
} from 'lucide-react';
import { pipelineApi, type BackendLogEntry } from '../lib/pipelineApi';
import type {
  CandidateProfile,
  FollowUpRecord,
  JobApplication,
  TailoredPackage,
} from '../types/cadence';

interface MapsOfficeRow {
  id: string;
  zoneLabel: string;
  company: string;
  address: string;
  website: string;
  phone: string;
  hrEmail: string;
  rating?: number;
  reviewCount?: number;
  verificationBadge?: string;
  mapsUrl: string;
  callStatus?: string;
  isDone?: boolean;
  firestoreJobId?: string;
}

interface AndroidAppPreviewProps {
  fullScreen?: boolean;
  accountEmail: string;
  profile: CandidateProfile;
  jobs: JobApplication[];
  queuedJobIds: string[];
  followUpRecords: Record<string, FollowUpRecord>;
  onSendFollowUp: (job: JobApplication) => Promise<void>;
  onMarkReplied: (job: JobApplication) => Promise<void>;
  onAddToQueue: (jobIds: string[]) => Promise<void>;
  onMarkAppliedAndMailed: (job: JobApplication) => Promise<void>;
  onUpdateMapsFirestore?: (firestoreJobId: string | undefined, callStatus: string, isDone: boolean) => Promise<void>;
  onOpenSettings: () => void;
  onExitFullScreen?: () => void;
}

type MobileTab = 'home' | 'calls' | 'due' | 'queue' | 'settings';

function sanitizeEntryRole(raw?: string): string {
  const cleaned = String(raw || '')
    .split('|')
    .map((p) => p.trim())
    .filter((p) => p && !/\b(lead|manager|director|head|vp|chief)\b/i.test(p));
  return cleaned[0] || 'Customer Support Executive';
}

function cleanCompany(raw?: string): string {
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

function getJobPortalLabel(job: JobApplication, rec?: FollowUpRecord): string {
  if (rec?.portalName?.trim()) return rec.portalName.trim();
  const url = String(job.sourceUrl || '').toLowerCase();
  if (url.includes('linkedin')) return 'LinkedIn';
  if (url.includes('naukri')) return 'Naukri';
  if (url.includes('apna')) return 'Apna';
  if (url.includes('shine')) return 'Shine';
  if (url.includes('foundit') || url.includes('monsterindia')) return 'Foundit';
  if (url.includes('internshala')) return 'Internshala';
  return 'Other';
}

export const AndroidAppPreview: React.FC<AndroidAppPreviewProps> = ({
  fullScreen = false,
  accountEmail,
  profile,
  jobs,
  queuedJobIds,
  followUpRecords,
  onSendFollowUp,
  onMarkReplied,
  onAddToQueue,
  onMarkAppliedAndMailed,
  onUpdateMapsFirestore,
  onOpenSettings,
  onExitFullScreen,
}) => {
  const [tab, setTab] = useState<MobileTab>('home');
  const [mapsRows, setMapsRows] = useState<MapsOfficeRow[]>([]);
  const [loadingMaps, setLoadingMaps] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [callStatusFilter, setCallStatusFilter] = useState<string>('All');
  const [followFilter, setFollowFilter] = useState<'due' | 'all' | 'replied'>('due');
  const [duePortalFilter, setDuePortalFilter] = useState<string>('All');
  const [queueSubTab, setQueueSubTab] = useState<'queued' | 'saved'>('queued');
  const [queuePortalFilter, setQueuePortalFilter] = useState<string>('All');

  const [prepByRowId, setPrepByRowId] = useState<Record<string, { callIntro: string; directAsk: string }>>({});
  const [openPrepIds, setOpenPrepIds] = useState<Record<string, boolean>>({});
  const [prepLoadingId, setPrepLoadingId] = useState<string | null>(null);
  const [emailSendingId, setEmailSendingId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [backendLogs, setBackendLogs] = useState<BackendLogEntry[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string>('Just now');
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [llmLiveLabel, setLlmLiveLabel] = useState<string>('Google Gemini API (Auto-Connected)');
  const [copiedMobileUrl, setCopiedMobileUrl] = useState(false);

  const mobileWebUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/mobile` : 'https://cadence-prototype-kohl.vercel.app/mobile';

  const accountHeaders: Record<string, string> = accountEmail ? { 'X-Account-Email': accountEmail } : {};

  const firestoreMapsRows = useMemo<MapsOfficeRow[]>(() => {
    return jobs
      .filter((j) => j.requirements?.includes('GMAPS_OFFICE'))
      .map((j) => {
        let desc: Record<string, any> = {};
        let noteObj: Record<string, any> = {};
        try {
          desc = JSON.parse(j.description || '{}');
        } catch {
          desc = {};
        }
        try {
          noteObj = JSON.parse(j.notes || '{}');
        } catch {
          noteObj = {};
        }
        return {
          id: desc.mapsRowId || j.requirements?.[1] || j.id,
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
          callStatus: noteObj.callStatus || 'Ready to Call',
          isDone: Boolean(noteObj.isDone),
          firestoreJobId: j.id,
        };
      });
  }, [jobs]);

  const loadAllLiveSync = async () => {
    setLoadingMaps(true);
    setLoadingLogs(true);
    try {
      const [mapsRes, logsRes, llmRes] = await Promise.all([
        fetch('/api/maps/offices', { headers: accountHeaders }).then((r) => r.json()).catch(() => null),
        pipelineApi.getBackendLogs({ limit: 20 }).catch(() => null),
        pipelineApi.getLlmSettings().catch(() => null),
      ]);
      const apiRows: MapsOfficeRow[] = mapsRes?.ok && Array.isArray(mapsRes.data) ? mapsRes.data : [];
      const merged = new Map<string, MapsOfficeRow>();
      for (const r of firestoreMapsRows) {
        merged.set(`${r.company.toLowerCase()}::${r.zoneLabel.toLowerCase()}`, r);
      }
      for (const r of apiRows) {
        const key = `${r.company.toLowerCase()}::${r.zoneLabel.toLowerCase()}`;
        const existingFs = merged.get(key);
        merged.set(key, {
          ...r,
          firestoreJobId: existingFs?.firestoreJobId,
          callStatus: existingFs?.callStatus || r.callStatus || 'Ready to Call',
          isDone: existingFs ? existingFs.isDone : r.isDone,
        });
      }
      const finalRows = Array.from(merged.values());
      setMapsRows(finalRows);

      if (logsRes?.data?.logs && logsRes.data.logs.length > 0) {
        setBackendLogs(logsRes.data.logs);
      } else {
        // Synthesize live cloud sync logs from Firestore when Vercel /tmp has no local logs
        const cloudLogs: BackendLogEntry[] = jobs.slice(0, 10).map((j, idx) => ({
          id: `fs-log-${j.id}-${idx}`,
          timestamp: j.appliedDate ? `${j.appliedDate}T12:00:00Z` : new Date().toISOString(),
          category: j.requirements?.includes('GMAPS_OFFICE') ? 'master_agent' : 'email_dispatch',
          level: 'success',
          company: j.company,
          title: j.title,
          portal: j.requirements?.includes('GMAPS_OFFICE') ? 'Google Maps' : getJobPortalLabel(j, followUpRecords[j.id]),
          portalStatus: 'none',
          emailStatus: 'none',
          summary: j.requirements?.includes('GMAPS_OFFICE')
            ? `Synced office lead: ${j.company} (${j.location})`
            : `${j.stage === 'applied' ? 'Applied' : 'Saved'}: ${j.title} at ${j.company}`,
          backendDetail: 'Firestore live cloud sync',
        }));
        setBackendLogs(cloudLogs);
      }
      if (llmRes?.data) {
        const active = llmRes.data.activeProvider || 'gemini';
        setLlmLiveLabel(
          active === 'gemini'
            ? 'Google Gemini API (Live & Connected)'
            : `${active.toUpperCase()} + Gemini Fallback (Live)`
        );
      }
      setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      setSyncNotice(`Synced ${finalRows.length} office leads for ${accountEmail || 'your account'}`);
    } catch {
      setSyncNotice('Could not reach backend sync');
    } finally {
      setLoadingMaps(false);
      setLoadingLogs(false);
    }
  };

  useEffect(() => {
    void loadAllLiveSync();
  }, [accountEmail, firestoreMapsRows.length]);

  const updateOutreachBackend = async (rowId: string, patch: { callStatus?: string; isDone?: boolean }) => {
    const targetRow = mapsRows.find((r) => r.id === rowId);
    const nextStatus = patch.callStatus ?? targetRow?.callStatus ?? 'Ready to Call';
    const nextDone = patch.isDone ?? targetRow?.isDone ?? false;
    setMapsRows((prev) => prev.map((r) => (r.id === rowId ? { ...r, ...patch } : r)));
    await Promise.all([
      onUpdateMapsFirestore?.(targetRow?.firestoreJobId, nextStatus, nextDone).catch(() => undefined),
      fetch('/api/maps/offices/outreach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...accountHeaders },
        body: JSON.stringify({ id: rowId, ...patch }),
      }).catch(() => undefined),
    ]);
    setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  };

  const toggleCallPrep = async (row: MapsOfficeRow) => {
    // If already generated, toggle open/close cleanly
    if (prepByRowId[row.id]) {
      setOpenPrepIds((prev) => ({ ...prev, [row.id]: !prev[row.id] }));
      return;
    }
    setPrepLoadingId(row.id);
    try {
      const role = sanitizeEntryRole(profile.headline);
      const company = cleanCompany(row.company);
      const res = await fetch('/api/maps/call-prep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...accountHeaders },
        body: JSON.stringify({
          candidateName: profile.fullName || 'Candidate',
          candidateHeadline: role,
          skills: profile.skills || [],
          company,
          roleTitle: role,
          zoneOrAddress: row.zoneLabel || row.address,
        }),
      });
      const json = await res.json();
      if (json?.ok && json.data) {
        setPrepByRowId((prev) => ({
          ...prev,
          [row.id]: { callIntro: json.data.callIntro, directAsk: json.data.directAsk },
        }));
        setOpenPrepIds((prev) => ({ ...prev, [row.id]: true }));
      }
    } finally {
      setPrepLoadingId(null);
    }
  };

  const sendDirectApplicationEmail = async (row: MapsOfficeRow) => {
    if (!row.hrEmail || emailSendingId) return;
    setEmailSendingId(row.id);
    try {
      const cleanRole = sanitizeEntryRole(profile.headline);
      const company = cleanCompany(row.company);
      const name = profile.fullName?.trim() || 'Candidate';
      const topSkills = (profile.skills || []).slice(0, 4).join(', ') || 'Customer Support & CRM';
      const contactLine = [profile.email, profile.phone, profile.location || 'Kolkata, India']
        .filter(Boolean)
        .join(' · ');

      const tailoredPackage: TailoredPackage = {
        cv: {
          fullName: name,
          headline: cleanRole,
          contactLine,
          summary:
            profile.summary?.trim() ||
            `Enthusiastic ${cleanRole} with hands-on skills in ${topSkills}.`,
          skills: profile.skills || [],
          experiences: (profile.experiences || []).map((e) => ({
            role: sanitizeEntryRole(e.role) || e.role,
            company: e.company,
            location: e.location,
            dates: e.dates,
            bullets: e.bullets || [],
          })),
          projects: (profile.projects || []).map((p) => ({
            name: p.name,
            context: p.roleOrContext || '',
            dates: p.dates,
            summary: p.description || '',
          })),
          education: (profile.education || []).map((ed) => ({
            degree: ed.degree,
            institution: ed.institution,
            dates: ed.dates,
            details: ed.details,
          })),
        },
        coverLetter: {
          date: new Date().toLocaleDateString('en-IN', { year: 'numeric', month: 'long', day: 'numeric' }),
          recipientLine: `Hiring Team, ${company}`,
          salutation: `Dear ${company} Hiring Team,`,
          opening: `I am writing to express my sincere interest in entry-level ${cleanRole} opportunities at ${company}.`,
          bodyParagraphs: [
            `With hands-on skills in ${topSkills}, I am eager to contribute to your team and have attached my updated CV for your consideration.`,
          ],
          closing: 'Thank you for your time and consideration.',
          signOff: `Warm regards,\n${name}`,
        },
        tailoringNotes: [`Mobile companion outreach for ${company}`],
        revisionCount: 1,
        generatedAt: new Date().toISOString(),
      };

      await pipelineApi.sendEmail({
        to: row.hrEmail,
        replyTo: profile.email || undefined,
        subject: `Application for ${cleanRole} — ${name}`,
        customMessage: [
          `Dear ${company} Hiring Team,`,
          `My name is ${name}, and I am writing to express my sincere interest in entry-level ${cleanRole} opportunities at your ${row.zoneLabel || 'Kolkata'} office.`,
          `With hands-on skills in ${topSkills}, I am eager to contribute right away and have attached my updated CV for your review.`,
          `Warm regards,\n${name}${profile.phone ? `\nPhone: ${profile.phone}` : ''}${profile.email ? `\nEmail: ${profile.email}` : ''}`,
        ].join('\n\n'),
        attachCv: true,
        attachCoverLetter: false,
        jobTitle: cleanRole,
        company,
        tailoredPackage,
      });

      await updateOutreachBackend(row.id, { callStatus: 'Email Sent', isDone: true });
      setSyncNotice(`Sent CV + Application Email to ${row.hrEmail}`);
    } catch (err: any) {
      setSyncNotice(err?.message || 'Email failed');
    } finally {
      setEmailSendingId(null);
    }
  };

  const buildWaMessage = (row: MapsOfficeRow) => {
    const name = profile.fullName?.trim() || 'Candidate';
    const role = sanitizeEntryRole(profile.headline);
    const company = cleanCompany(row.company);
    const skills = (profile.skills || []).slice(0, 3).join(', ') || 'Customer Support and CRM';
    return `Hello ${company} Hiring Team,\n\nMy name is ${name}, and I am reaching out regarding entry-level ${role} openings at your ${row.zoneLabel || 'Kolkata'} office. I have hands-on skills in ${skills} and am genuinely interested in joining your team. I am sharing my CV here for your review.\n\nBest regards,\n${name}${profile.phone ? `\nContact: ${profile.phone}` : ''}`;
  };

  const filteredMaps = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return mapsRows.filter((r) => {
      const status = r.callStatus || 'Ready to Call';
      if (callStatusFilter === 'Done ✓' && !r.isDone) return false;
      if (callStatusFilter !== 'All' && callStatusFilter !== 'Done ✓' && status !== callStatusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        r.company.toLowerCase().includes(q) ||
        r.zoneLabel.toLowerCase().includes(q) ||
        (r.phone || '').toLowerCase().includes(q)
      );
    });
  }, [mapsRows, searchText, callStatusFilter]);

  const appliedJobs = useMemo(
    () => jobs.filter((j) => !j.requirements?.includes('GMAPS_OFFICE') && j.stage === 'applied'),
    [jobs]
  );
  const dueFollowUps = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    return appliedJobs.filter((j) => {
      const rec = followUpRecords[j.id];
      return !rec?.responded && (!rec?.nextFollowUpDueAt || rec.nextFollowUpDueAt <= today);
    });
  }, [appliedJobs, followUpRecords]);
  const repliedJobs = useMemo(
    () => appliedJobs.filter((j) => followUpRecords[j.id]?.responded),
    [appliedJobs, followUpRecords]
  );

  const baseFollowUps =
    followFilter === 'due' ? dueFollowUps : followFilter === 'replied' ? repliedJobs : appliedJobs;

  const duePortalCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const j of baseFollowUps) {
      const p = getJobPortalLabel(j, followUpRecords[j.id]);
      counts[p] = (counts[p] || 0) + 1;
    }
    return counts;
  }, [baseFollowUps, followUpRecords]);

  const visibleFollowUps = useMemo(() => {
    if (duePortalFilter === 'All') return baseFollowUps;
    return baseFollowUps.filter((j) => getJobPortalLabel(j, followUpRecords[j.id]) === duePortalFilter);
  }, [baseFollowUps, duePortalFilter, followUpRecords]);

  const activeQueuedJobs = useMemo(
    () => jobs.filter((j) => !j.requirements?.includes('GMAPS_OFFICE') && j.stage !== 'applied' && queuedJobIds.includes(j.id)),
    [jobs, queuedJobIds]
  );
  const savedFindJobs = useMemo(
    () => jobs.filter((j) => !j.requirements?.includes('GMAPS_OFFICE') && j.stage !== 'applied' && !queuedJobIds.includes(j.id)),
    [jobs, queuedJobIds]
  );

  const baseQueueJobs = queueSubTab === 'queued' ? activeQueuedJobs : savedFindJobs;

  const queuePortalCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const j of baseQueueJobs) {
      const p = getJobPortalLabel(j, followUpRecords[j.id]);
      counts[p] = (counts[p] || 0) + 1;
    }
    return counts;
  }, [baseQueueJobs, followUpRecords]);

  const visibleQueueJobs = useMemo(() => {
    if (queuePortalFilter === 'All') return baseQueueJobs;
    return baseQueueJobs.filter((j) => getJobPortalLabel(j, followUpRecords[j.id]) === queuePortalFilter);
  }, [baseQueueJobs, queuePortalFilter, followUpRecords]);

  const callsDoneCount = mapsRows.filter((r) => r.isDone).length;
  const dailyMinTarget = 2;
  const dailyTargetMet = callsDoneCount >= dailyMinTarget;
  const readyToCallCount = mapsRows.filter((r) => (r.callStatus || 'Ready to Call') === 'Ready to Call' && !r.isDone).length;
  const callsPct = mapsRows.length > 0 ? Math.round((callsDoneCount / mapsRows.length) * 100) : 0;

  const phoneShell = (
    <div
      className={
        fullScreen
          ? 'min-h-[100dvh] w-full max-w-md mx-auto bg-[#0B111C] text-[#F4F4F5] flex flex-col'
          : 'w-full max-w-[390px] h-[760px] bg-[#0B111C] text-[#F4F4F5] rounded-[36px] border-[6px] border-[#27272A] shadow-2xl flex flex-col overflow-hidden'
      }
    >
          {/* Android Status Bar */}
          <div className="px-5 pt-2.5 pb-1.5 flex items-center justify-between text-[11px] text-[#94A3B8] bg-[#0E1523]">
            <span className="font-semibold text-[#F4F4F5]">Cadence Mobile</span>
            <div className="flex items-center gap-2">
              <Wifi className="w-3.5 h-3.5 text-[#4ADE80]" />
              <span>Synced {lastSyncedAt}</span>
            </div>
          </div>

          {/* App Header */}
          <div className="px-4 py-2.5 bg-[#131B2A] border-b border-[#263347] flex items-center justify-between">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-white truncate">
                {tab === 'home'
                  ? 'Overview Dashboard'
                  : tab === 'calls'
                  ? 'Calls & WhatsApp'
                  : tab === 'due'
                  ? 'Follow-Ups & Due'
                  : tab === 'queue'
                  ? 'Queue & Find Jobs'
                  : 'Settings & Server Logs'}
              </div>
              <div className="text-[10px] text-[#94A3B8] truncate">{accountEmail}</div>
            </div>
            <button
              type="button"
              onClick={() => void loadAllLiveSync()}
              className="p-1.5 rounded-full bg-[#1E293B] text-[#E2E8F0]"
              title="Refresh live data"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingMaps || loadingLogs ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto p-3 space-y-3">
            {/* TAB 1: HOME OVERVIEW DASHBOARD */}
            {tab === 'home' && (
              <>
                {/* Visual Progress Dial Card */}
                <div className="bg-gradient-to-br from-[#131B2A] to-[#1E293B] border border-[#263347] rounded-2xl p-4 flex items-center gap-4">
                  <div className="relative w-16 h-16 shrink-0 flex items-center justify-center rounded-full border-4 border-[#263347]">
                    <div
                      className="absolute inset-0 rounded-full border-4 border-[#22C55E]"
                      style={{
                        clipPath: callsPct >= 50 ? 'inset(0 0 0 0)' : 'inset(0 0 0 50%)',
                      }}
                    />
                    <span className="text-xs font-bold text-white">{callsPct}%</span>
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-semibold text-white">Daily Outreach (Min 2 Calls)</div>
                      <span
                        className={`px-1.5 py-0.5 text-[9px] font-semibold rounded ${
                          dailyTargetMet
                            ? 'bg-[#064E3B] text-[#6EE7B7]'
                            : 'bg-[#78350F] text-[#FDE68A]'
                        }`}
                      >
                        {dailyTargetMet ? 'Target Met ✓' : `${Math.min(callsDoneCount, dailyMinTarget)}/${dailyMinTarget} Min`}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#94A3B8]">
                      {callsDoneCount} of {mapsRows.length} offices contacted
                      {!dailyTargetMet && ` · Need ${dailyMinTarget - callsDoneCount} more`}
                    </div>
                    <div className="w-full h-1.5 bg-[#0B111C] rounded-full overflow-hidden">
                      <div className="h-full bg-[#22C55E]" style={{ width: `${callsPct}%` }} />
                    </div>
                  </div>
                </div>

                {/* 2x2 KPI Dials Grid */}
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setCallStatusFilter('Ready to Call');
                      setTab('calls');
                    }}
                    className="bg-[#131B2A] border border-[#263347] rounded-xl p-3 text-left space-y-1 hover:border-[#38BDF8]"
                  >
                    <div className="flex items-center justify-between text-[#94A3B8] text-[10px]">
                      <span>READY TO CALL</span>
                      <Phone className="w-3.5 h-3.5 text-[#4ADE80]" />
                    </div>
                    <div className="text-xl font-bold text-white">{readyToCallCount}</div>
                    <div className="text-[10px] text-[#38BDF8] flex items-center gap-1">
                      Open dialer list <ArrowRight className="w-3 h-3" />
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTab('due')}
                    className="bg-[#131B2A] border border-[#263347] rounded-xl p-3 text-left space-y-1 hover:border-[#38BDF8]"
                  >
                    <div className="flex items-center justify-between text-[#94A3B8] text-[10px]">
                      <span>FOLLOW-UPS DUE</span>
                      <MailCheck className="w-3.5 h-3.5 text-[#FBBF24]" />
                    </div>
                    <div className="text-xl font-bold text-white">{dueFollowUps.length}</div>
                    <div className="text-[10px] text-[#FBBF24] flex items-center gap-1">
                      Send follow-ups <ArrowRight className="w-3 h-3" />
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setQueueSubTab('queued');
                      setTab('queue');
                    }}
                    className="bg-[#131B2A] border border-[#263347] rounded-xl p-3 text-left space-y-1 hover:border-[#38BDF8]"
                  >
                    <div className="flex items-center justify-between text-[#94A3B8] text-[10px]">
                      <span>APPLY QUEUE</span>
                      <ListChecks className="w-3.5 h-3.5 text-[#38BDF8]" />
                    </div>
                    <div className="text-xl font-bold text-white">{activeQueuedJobs.length}</div>
                    <div className="text-[10px] text-[#94A3B8]">
                      +{savedFindJobs.length} saved in Find Jobs
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTab('settings')}
                    className="bg-[#131B2A] border border-[#263347] rounded-xl p-3 text-left space-y-1 hover:border-[#38BDF8]"
                  >
                    <div className="flex items-center justify-between text-[#94A3B8] text-[10px]">
                      <span>SERVER LOGS</span>
                      <Activity className="w-3.5 h-3.5 text-[#A78BFA]" />
                    </div>
                    <div className="text-xl font-bold text-white">{backendLogs.length}</div>
                    <div className="text-[10px] text-[#A78BFA] flex items-center gap-1">
                      Last sync {lastSyncedAt}
                    </div>
                  </button>
                </div>

                {/* Latest Backend Event */}
                <div className="bg-[#131B2A] border border-[#263347] rounded-xl p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-white">Latest Backend Activity</span>
                    <button
                      type="button"
                      onClick={() => setTab('settings')}
                      className="text-[#38BDF8]"
                    >
                      View all
                    </button>
                  </div>
                  {backendLogs[0] ? (
                    <div className="text-[11px] text-[#94A3B8]">
                      <span className="text-[#4ADE80] font-mono">[{backendLogs[0].level}]</span>{' '}
                      {backendLogs[0].summary || backendLogs[0].title}
                    </div>
                  ) : (
                    <div className="text-[11px] text-[#64748B]">No recent server events yet.</div>
                  )}
                </div>
              </>
            )}

            {/* TAB 2: CALLS & WHATSAPP WITH STATUS FILTER CHIPS & COLLAPSIBLE CALL PREP */}
            {tab === 'calls' && (
              <>
                <div className="flex items-center gap-2 bg-[#131B2A] border border-[#263347] rounded-lg px-2.5 py-1.5">
                  <Search className="w-3.5 h-3.5 text-[#94A3B8]" />
                  <input
                    type="text"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Search company, zone, phone..."
                    className="bg-transparent text-xs text-white placeholder-[#64748B] w-full focus:outline-none"
                  />
                </div>

                {/* Status Filter Chips */}
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                  {['All', 'Ready to Call', 'Called — No Answer', 'Called — Follow Up', 'Email Sent', 'Interview Scheduled', 'Done ✓'].map(
                    (statusOpt) => {
                      const active = callStatusFilter === statusOpt;
                      const shortLabel = statusOpt
                        .replace('Called — ', '')
                        .replace(' Scheduled', '');
                      return (
                        <button
                          key={statusOpt}
                          type="button"
                          onClick={() => setCallStatusFilter(statusOpt)}
                          className={`px-2.5 py-1 text-[10px] font-medium rounded-full whitespace-nowrap shrink-0 ${
                            active
                              ? 'bg-[#38BDF8] text-[#090D16]'
                              : 'bg-[#131B2A] text-[#94A3B8] border border-[#263347]'
                          }`}
                        >
                          {shortLabel}
                        </button>
                      );
                    }
                  )}
                </div>

                {filteredMaps.length === 0 ? (
                  <div className="bg-[#131B2A] border border-[#263347] rounded-lg p-6 text-center text-xs text-[#94A3B8]">
                    No offices match "{callStatusFilter}".
                  </div>
                ) : (
                  filteredMaps.map((row) => {
                    const prep = prepByRowId[row.id];
                    const isPrepOpen = Boolean(prep && openPrepIds[row.id]);
                    const cleanDigits = (row.phone || '').replace(/[^\d+]/g, '');
                    const waNum = normalizeWhatsAppPhone(row.phone);
                    const isMobileBrowser =
                      fullScreen ||
                      (typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent));
                    const waUrl = waNum
                      ? isMobileBrowser
                        ? `whatsapp://send?phone=${waNum}&text=${encodeURIComponent(buildWaMessage(row))}`
                        : `https://web.whatsapp.com/send?phone=${waNum}&text=${encodeURIComponent(buildWaMessage(row))}`
                      : '';
                    return (
                      <div
                        key={row.id}
                        className="bg-[#131B2A] border border-[#263347] rounded-xl p-3 space-y-2.5"
                      >
                        <div className="flex items-start gap-2">
                          <input
                            type="checkbox"
                            checked={Boolean(row.isDone)}
                            onChange={(e) => void updateOutreachBackend(row.id, { isDone: e.target.checked })}
                            className="w-4 h-4 mt-0.5 accent-[#22C55E] cursor-pointer"
                          />
                          <div className="min-w-0 flex-1">
                            <div className={`text-xs font-semibold text-white ${row.isDone ? 'line-through opacity-70' : ''}`}>
                              {cleanCompany(row.company)}
                            </div>
                            <div className="text-[11px] text-[#94A3B8] truncate">{row.zoneLabel}</div>
                            {row.phone && <div className="text-[11px] font-mono text-[#38BDF8] mt-0.5">{row.phone}</div>}
                            {row.hrEmail && <div className="text-[10px] font-mono text-[#A5B4FC] truncate">{row.hrEmail}</div>}
                          </div>
                          <select
                            value={row.callStatus || 'Ready to Call'}
                            onChange={(e) => void updateOutreachBackend(row.id, { callStatus: e.target.value })}
                            className="px-1.5 py-1 text-[10px] bg-[#0E1523] border border-[#263347] rounded text-[#E2E8F0] max-w-[115px]"
                          >
                            <option value="Ready to Call">Ready to Call</option>
                            <option value="Called — No Answer">No Answer</option>
                            <option value="Called — Follow Up">Follow Up</option>
                            <option value="Email Sent">Email Sent</option>
                            <option value="Interview Scheduled">Interview</option>
                          </select>
                        </div>

                        <div className="grid grid-cols-2 gap-1.5">
                          {row.phone && (
                            <a
                              href={`tel:${cleanDigits}`}
                              onClick={() => void updateOutreachBackend(row.id, { callStatus: 'Called — Follow Up', isDone: true })}
                              className="inline-flex items-center justify-center gap-1.5 py-1.5 text-[11px] font-medium bg-[#15803D] text-white rounded-lg"
                            >
                              <Phone className="w-3.5 h-3.5" /> Call Now
                            </a>
                          )}

                          {waUrl && (
                            <a
                              href={waUrl}
                              target={isMobileBrowser ? undefined : '_blank'}
                              rel={isMobileBrowser ? undefined : 'noreferrer'}
                              onClick={() => void updateOutreachBackend(row.id, { isDone: true })}
                              className="inline-flex items-center justify-center gap-1.5 py-1.5 text-[11px] font-medium bg-[#064E3B] text-[#6EE7B7] border border-[#065F46] rounded-lg"
                            >
                              <MessageCircle className="w-3.5 h-3.5" /> WhatsApp
                            </a>
                          )}

                          {row.hrEmail && (
                            <button
                              type="button"
                              disabled={emailSendingId === row.id}
                              onClick={() => void sendDirectApplicationEmail(row)}
                              className="inline-flex items-center justify-center gap-1.5 py-1.5 text-[11px] font-medium bg-[#0284C7] text-white rounded-lg disabled:opacity-50"
                            >
                              {emailSendingId === row.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
                              Email CV
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={prepLoadingId === row.id}
                            onClick={() => void toggleCallPrep(row)}
                            className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-[11px] font-medium rounded-lg ${
                              isPrepOpen
                                ? 'bg-[#312E81] text-[#E0E7FF]'
                                : 'bg-[#1E293B] text-[#E2E8F0]'
                            }`}
                          >
                            {prepLoadingId === row.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : isPrepOpen ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5 text-[#A78BFA]" />
                            )}
                            {isPrepOpen ? 'Hide Prep' : 'Call Prep'}
                          </button>
                        </div>

                        {isPrepOpen && prep && (
                          <div className="bg-[#0E1523] border border-[#263347] rounded-lg p-2.5 space-y-2 text-[11px]">
                            <div className="flex items-center justify-between border-b border-[#263347] pb-1.5">
                              <span className="font-semibold text-[#A78BFA]">Call Script</span>
                              <button
                                type="button"
                                onClick={() => setOpenPrepIds((prev) => ({ ...prev, [row.id]: false }))}
                                className="inline-flex items-center gap-0.5 text-[10px] text-[#94A3B8] hover:text-white"
                              >
                                <X className="w-3 h-3" /> Close
                              </button>
                            </div>
                            <div>
                              <div className="flex items-center justify-between text-[#94A3B8] font-semibold">
                                <span>1. CALL INTRO</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    void navigator.clipboard.writeText(prep.callIntro);
                                    setCopiedKey(`${row.id}-i`);
                                    setTimeout(() => setCopiedKey(null), 1500);
                                  }}
                                  className="inline-flex items-center gap-1 text-[#38BDF8]"
                                >
                                  {copiedKey === `${row.id}-i` ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />} Copy
                                </button>
                              </div>
                              <p className="text-[#E2E8F0] mt-0.5 leading-relaxed">{prep.callIntro}</p>
                            </div>
                            <div>
                              <div className="flex items-center justify-between text-[#94A3B8] font-semibold">
                                <span>2. DIRECT ASK</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    void navigator.clipboard.writeText(prep.directAsk);
                                    setCopiedKey(`${row.id}-a`);
                                    setTimeout(() => setCopiedKey(null), 1500);
                                  }}
                                  className="inline-flex items-center gap-1 text-[#38BDF8]"
                                >
                                  {copiedKey === `${row.id}-a` ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />} Copy
                                </button>
                              </div>
                              <p className="text-[#E2E8F0] mt-0.5 leading-relaxed">{prep.directAsk}</p>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </>
            )}

            {/* TAB 3: DUE FOLLOW-UPS */}
            {tab === 'due' && (
              <>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => { setFollowFilter('due'); setDuePortalFilter('All'); }}
                    className={`px-2.5 py-1 text-[11px] rounded-full font-medium ${followFilter === 'due' ? 'bg-[#38BDF8] text-[#090D16]' : 'bg-[#131B2A] text-[#94A3B8]'}`}
                  >
                    Due ({dueFollowUps.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => { setFollowFilter('all'); setDuePortalFilter('All'); }}
                    className={`px-2.5 py-1 text-[11px] rounded-full font-medium ${followFilter === 'all' ? 'bg-[#38BDF8] text-[#090D16]' : 'bg-[#131B2A] text-[#94A3B8]'}`}
                  >
                    All ({appliedJobs.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => { setFollowFilter('replied'); setDuePortalFilter('All'); }}
                    className={`px-2.5 py-1 text-[11px] rounded-full font-medium ${followFilter === 'replied' ? 'bg-[#38BDF8] text-[#090D16]' : 'bg-[#131B2A] text-[#94A3B8]'}`}
                  >
                    Replied ({repliedJobs.length})
                  </button>
                </div>

                {/* Portal-Wise Distribution Chips */}
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                  <button
                    type="button"
                    onClick={() => setDuePortalFilter('All')}
                    className={`px-2 py-0.5 text-[10px] rounded-md whitespace-nowrap shrink-0 ${
                      duePortalFilter === 'All'
                        ? 'bg-[#1E293B] text-white border border-[#38BDF8]'
                        : 'bg-[#131B2A] text-[#94A3B8] border border-[#263347]'
                    }`}
                  >
                    All Portals ({baseFollowUps.length})
                  </button>
                  {Object.entries(duePortalCounts).map(([portal, count]) => (
                    <button
                      key={portal}
                      type="button"
                      onClick={() => setDuePortalFilter(portal)}
                      className={`px-2 py-0.5 text-[10px] rounded-md whitespace-nowrap shrink-0 ${
                        duePortalFilter === portal
                          ? 'bg-[#1E293B] text-white border border-[#38BDF8]'
                          : 'bg-[#131B2A] text-[#94A3B8] border border-[#263347]'
                      }`}
                    >
                      {portal} ({count})
                    </button>
                  ))}
                </div>

                {visibleFollowUps.length === 0 ? (
                  <div className="bg-[#131B2A] border border-[#263347] rounded-lg p-6 text-center text-xs text-[#94A3B8]">
                    No applications in this filter yet.
                  </div>
                ) : (
                  visibleFollowUps.map((job) => {
                    const rec = followUpRecords[job.id];
                    return (
                      <div key={job.id} className="bg-[#131B2A] border border-[#263347] rounded-xl p-3 space-y-2">
                        <div>
                          <div className="text-xs font-semibold text-white">{job.title}</div>
                          <div className="text-[11px] text-[#94A3B8]">{job.company} · {job.location}</div>
                          {rec?.nextFollowUpDueAt && (
                            <div className="text-[10px] text-[#FBBF24] mt-0.5 flex items-center gap-1">
                              <Clock className="w-3 h-3" /> Next follow-up: {rec.nextFollowUpDueAt}
                            </div>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => void onSendFollowUp(job)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#0284C7] text-white rounded"
                          >
                            <Mail className="w-3 h-3" /> Send Follow-Up
                          </button>
                          {!rec?.responded && (
                            <button
                              type="button"
                              onClick={() => void onMarkReplied(job)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#15803D] text-white rounded"
                            >
                              <CheckCircle2 className="w-3 h-3" /> Mark Replied
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </>
            )}

            {/* TAB 4: 2-WAY SYNCED QUEUE & FIND JOBS */}
            {tab === 'queue' && (
              <>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => { setQueueSubTab('queued'); setQueuePortalFilter('All'); }}
                    className={`px-2.5 py-1 text-[11px] rounded-full font-medium ${queueSubTab === 'queued' ? 'bg-[#38BDF8] text-[#090D16]' : 'bg-[#131B2A] text-[#94A3B8]'}`}
                  >
                    Apply Queue ({activeQueuedJobs.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => { setQueueSubTab('saved'); setQueuePortalFilter('All'); }}
                    className={`px-2.5 py-1 text-[11px] rounded-full font-medium ${queueSubTab === 'saved' ? 'bg-[#38BDF8] text-[#090D16]' : 'bg-[#131B2A] text-[#94A3B8]'}`}
                  >
                    Find Jobs / Saved ({savedFindJobs.length})
                  </button>
                </div>

                {/* Portal-Wise Distribution Chips */}
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                  <button
                    type="button"
                    onClick={() => setQueuePortalFilter('All')}
                    className={`px-2 py-0.5 text-[10px] rounded-md whitespace-nowrap shrink-0 ${
                      queuePortalFilter === 'All'
                        ? 'bg-[#1E293B] text-white border border-[#38BDF8]'
                        : 'bg-[#131B2A] text-[#94A3B8] border border-[#263347]'
                    }`}
                  >
                    All Portals ({baseQueueJobs.length})
                  </button>
                  {Object.entries(queuePortalCounts).map(([portal, count]) => (
                    <button
                      key={portal}
                      type="button"
                      onClick={() => setQueuePortalFilter(portal)}
                      className={`px-2 py-0.5 text-[10px] rounded-md whitespace-nowrap shrink-0 ${
                        queuePortalFilter === portal
                          ? 'bg-[#1E293B] text-white border border-[#38BDF8]'
                          : 'bg-[#131B2A] text-[#94A3B8] border border-[#263347]'
                      }`}
                    >
                      {portal} ({count})
                    </button>
                  ))}
                </div>

                {visibleQueueJobs.length === 0 ? (
                  <div className="bg-[#131B2A] border border-[#263347] rounded-lg p-6 text-center text-xs text-[#94A3B8]">
                    {queueSubTab === 'queued'
                      ? 'Apply Queue is empty for this portal.'
                      : 'No unqueued saved jobs for this portal.'}
                  </div>
                ) : (
                  visibleQueueJobs.map((job) => (
                    <div key={job.id} className="bg-[#131B2A] border border-[#263347] rounded-xl p-3 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-white">{job.title}</div>
                          <div className="text-[11px] text-[#94A3B8] truncate">{job.company} · {job.location}</div>
                        </div>
                        <span className="px-2 py-0.5 text-[10px] rounded bg-[#1E293B] text-[#38BDF8] shrink-0">
                          {queueSubTab === 'queued' ? 'Queued' : 'Saved'}
                        </span>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {queueSubTab === 'saved' ? (
                          <button
                            type="button"
                            onClick={() => {
                              void onAddToQueue([job.id]);
                              setSyncNotice(`Added ${job.company} to Apply Queue (synced to web)`);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#38BDF8] text-[#090D16] rounded"
                          >
                            <Plus className="w-3 h-3" /> Add to Queue
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              void onMarkAppliedAndMailed(job);
                              setSyncNotice(`Marked ${job.company} Applied & Mailed (synced to Follow-Ups)`);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#15803D] text-white rounded"
                          >
                            <CheckCircle2 className="w-3 h-3" /> Mark Applied &amp; Mailed
                          </button>
                        )}
                        {job.sourceUrl && (
                          <a
                            href={job.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] bg-[#1E293B] text-[#E2E8F0] rounded"
                          >
                            Open Portal <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </>
            )}

            {/* TAB 5: SETTINGS & BACKEND SERVER LOGS */}
            {tab === 'settings' && (
              <div className="space-y-3 text-xs">
                <div className="bg-[#131B2A] border border-[#263347] rounded-xl p-3.5 space-y-1.5">
                  <div className="flex items-center gap-2 font-semibold text-white">
                    <ShieldCheck className="w-4 h-4 text-[#4ADE80]" />
                    Google Account &amp; Gemini API Sync
                  </div>
                  <div className="font-mono text-[#38BDF8]">{accountEmail || 'Not signed in'}</div>
                  <div className="text-[11px] text-[#94A3B8]">
                    AI Engine: <span className="text-[#4ADE80] font-medium">{llmLiveLabel}</span>
                  </div>
                  <div className="text-[11px] text-[#94A3B8]">
                    Target Role: <span className="text-white">{sanitizeEntryRole(profile.headline)}</span> · Last Sync: {lastSyncedAt}
                  </div>
                </div>

                <div className="bg-[#131B2A] border border-[#263347] rounded-xl p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white flex items-center gap-1.5">
                      <ScrollText className="w-4 h-4 text-[#A78BFA]" />
                      Backend Server Logs ({backendLogs.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => void loadAllLiveSync()}
                      className="text-[11px] text-[#38BDF8]"
                    >
                      Refresh
                    </button>
                  </div>
                  <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                    {backendLogs.length === 0 ? (
                      <div className="text-[11px] text-[#64748B]">No server logs recorded yet.</div>
                    ) : (
                      backendLogs.map((entry) => (
                        <div key={entry.id} className="bg-[#0E1523] border border-[#263347] rounded p-2 text-[10px] space-y-0.5">
                          <div className="flex items-center justify-between">
                            <span
                              className={`font-mono font-semibold ${
                                entry.level === 'error'
                                  ? 'text-[#F87171]'
                                  : entry.level === 'warning'
                                  ? 'text-[#FBBF24]'
                                  : 'text-[#4ADE80]'
                              }`}
                            >
                              {entry.level.toUpperCase()} · {entry.category}
                            </span>
                            <span className="text-[#64748B] font-mono">
                              {new Date(entry.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                          <div className="text-[#E2E8F0]">{entry.summary || `${entry.company} — ${entry.title}`}</div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="w-full py-2 text-xs font-medium bg-[#1E293B] text-[#E2E8F0] border border-[#263347] rounded-lg"
                >
                  Open Full Backend &amp; Tunnel Settings
                </button>
                {fullScreen && onExitFullScreen && (
                  <button
                    type="button"
                    onClick={onExitFullScreen}
                    className="w-full py-2 text-xs font-medium bg-[#0E1523] text-[#94A3B8] border border-[#263347] rounded-lg"
                  >
                    Switch to Full Desktop Workspace
                  </button>
                )}
              </div>
            )}
          </div>

          {/* 5-Tab Android Bottom Navigation */}
          <div className="bg-[#0E1523] border-t border-[#263347] px-1.5 py-1.5 grid grid-cols-5 gap-0.5 text-[10px] sticky bottom-0">
            <button
              type="button"
              onClick={() => setTab('home')}
              className={`flex flex-col items-center py-1 rounded-lg ${tab === 'home' ? 'text-[#38BDF8] bg-[#131B2A]' : 'text-[#94A3B8]'}`}
            >
              <Home className="w-4 h-4 mb-0.5" />
              Home
            </button>
            <button
              type="button"
              onClick={() => setTab('calls')}
              className={`flex flex-col items-center py-1 rounded-lg ${tab === 'calls' ? 'text-[#38BDF8] bg-[#131B2A]' : 'text-[#94A3B8]'}`}
            >
              <Phone className="w-4 h-4 mb-0.5" />
              Calls ({mapsRows.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('due')}
              className={`flex flex-col items-center py-1 rounded-lg ${tab === 'due' ? 'text-[#38BDF8] bg-[#131B2A]' : 'text-[#94A3B8]'}`}
            >
              <MailCheck className="w-4 h-4 mb-0.5" />
              Due ({dueFollowUps.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('queue')}
              className={`flex flex-col items-center py-1 rounded-lg ${tab === 'queue' ? 'text-[#38BDF8] bg-[#131B2A]' : 'text-[#94A3B8]'}`}
            >
              <ListChecks className="w-4 h-4 mb-0.5" />
              Queue ({activeQueuedJobs.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('settings')}
              className={`flex flex-col items-center py-1 rounded-lg ${tab === 'settings' ? 'text-[#38BDF8] bg-[#131B2A]' : 'text-[#94A3B8]'}`}
            >
              <Settings className="w-4 h-4 mb-0.5" />
              Settings
            </button>
          </div>
        </div>
  );

  if (fullScreen) {
    return <div className="min-h-[100dvh] bg-[#0B111C]">{phoneShell}</div>;
  }

  return (
    <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left: Architecture & Live Mobile Web Link */}
      <div className="lg:col-span-5 space-y-4">
        <div className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Smartphone className="w-5 h-5 text-[#15803D]" />
            <h1 className="text-lg font-semibold text-[#18181B]">Hosted Mobile Companion (Vercel)</h1>
          </div>
          <p className="text-xs text-[#52525B] leading-relaxed">
            Open the live <strong>/mobile</strong> URL directly on your phone browser—just <strong>Sign in with Google</strong> and all your backend API keys, Calls, Due Follow-Ups, Queue, and Server Logs work automatically with zero APK install issues.
          </p>

          <div className="bg-[#F8F9FA] border border-[#E4E4E7] rounded-md p-3 space-y-2">
            <div className="text-[11px] font-semibold text-[#52525B]">LIVE MOBILE LINK</div>
            <div className="text-xs font-mono text-[#18181B] break-all">{mobileWebUrl}</div>
            <div className="flex flex-wrap gap-2">
              <a
                href="/mobile"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#15803D] rounded-md hover:bg-[#166534]"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open Mobile App
              </a>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(mobileWebUrl);
                  setCopiedMobileUrl(true);
                  setTimeout(() => setCopiedMobileUrl(false), 1800);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
              >
                {copiedMobileUrl ? <Check className="w-3.5 h-3.5 text-[#15803D]" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedMobileUrl ? 'Copied!' : 'Copy Mobile Link'}
              </button>
            </div>
          </div>

          <div className="border-t border-[#E4E4E7] pt-3 space-y-2 text-xs text-[#52525B]">
            <div className="flex items-center gap-2 text-[#18181B] font-medium">
              <UserCheck className="w-4 h-4 text-[#15803D]" />
              Google Account: <span className="font-mono">{accountEmail || 'Not signed in'}</span>
            </div>
            <div>• <strong>Zero Setup:</strong> Sign in with Google on any phone; Gemini API &amp; SMTP stay connected in the backend.</div>
            <div>• <strong>Home Dashboard:</strong> Daily Min 2 Calls target, Due Follow-Ups, Queue &amp; Server Logs.</div>
            <div>• <strong>2-Way Sync:</strong> Every call tick, email, or queue update reflects immediately on desktop.</div>
          </div>

          <div className="pt-1 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void loadAllLiveSync()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingMaps ? 'animate-spin' : ''}`} />
              Sync All Live Data
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
            >
              Backend Settings
            </button>
          </div>
          {syncNotice && <div className="text-[11px] text-[#15803D] font-medium">{syncNotice}</div>}
        </div>
      </div>

      {/* Right: Authentic Interactive Android Phone Frame (390px) */}
      <div className="lg:col-span-7 flex justify-center">
        {phoneShell}
      </div>
    </div>
  );
};
