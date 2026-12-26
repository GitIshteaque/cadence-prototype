import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  ListChecks,
  Loader2,
  Mail,
  MailCheck,
  MessageCircle,
  Phone,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Sparkles,
  UserCheck,
  Wifi,
} from 'lucide-react';
import { pipelineApi } from '../lib/pipelineApi';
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
}

interface AndroidAppPreviewProps {
  accountEmail: string;
  profile: CandidateProfile;
  jobs: JobApplication[];
  queuedJobIds: string[];
  followUpRecords: Record<string, FollowUpRecord>;
  onSendFollowUp: (job: JobApplication) => Promise<void>;
  onMarkReplied: (job: JobApplication) => Promise<void>;
  onOpenSettings: () => void;
}

type MobileTab = 'calls' | 'followups' | 'queue' | 'account';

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

export const AndroidAppPreview: React.FC<AndroidAppPreviewProps> = ({
  accountEmail,
  profile,
  jobs,
  queuedJobIds,
  followUpRecords,
  onSendFollowUp,
  onMarkReplied,
  onOpenSettings,
}) => {
  const [tab, setTab] = useState<MobileTab>('calls');
  const [mapsRows, setMapsRows] = useState<MapsOfficeRow[]>([]);
  const [loadingMaps, setLoadingMaps] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [followFilter, setFollowFilter] = useState<'due' | 'all' | 'replied'>('due');
  const [prepByRowId, setPrepByRowId] = useState<Record<string, { callIntro: string; directAsk: string }>>({});
  const [prepLoadingId, setPrepLoadingId] = useState<string | null>(null);
  const [emailSendingId, setEmailSendingId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const loadLiveMaps = async () => {
    setLoadingMaps(true);
    try {
      const res = await fetch('/api/maps/offices');
      const json = await res.json();
      if (json?.ok && Array.isArray(json.data)) {
        setMapsRows(json.data);
        setSyncNotice(`Synced ${json.data.length} office leads for ${accountEmail || 'your account'}`);
      }
    } catch {
      setSyncNotice('Could not reach backend sync');
    } finally {
      setLoadingMaps(false);
    }
  };

  useEffect(() => {
    void loadLiveMaps();
  }, [accountEmail]);

  const updateOutreachBackend = async (rowId: string, patch: { callStatus?: string; isDone?: boolean }) => {
    setMapsRows((prev) =>
      prev.map((r) => (r.id === rowId ? { ...r, ...patch } : r))
    );
    try {
      await fetch('/api/maps/offices/outreach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: rowId, ...patch }),
      });
    } catch {
      // ignore transient network error
    }
  };

  const generateCallPrep = async (row: MapsOfficeRow) => {
    setPrepLoadingId(row.id);
    try {
      const role = sanitizeEntryRole(profile.headline);
      const company = cleanCompany(row.company);
      const res = await fetch('/api/maps/call-prep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
    if (!q) return mapsRows;
    return mapsRows.filter(
      (r) =>
        r.company.toLowerCase().includes(q) ||
        r.zoneLabel.toLowerCase().includes(q) ||
        (r.phone || '').toLowerCase().includes(q)
    );
  }, [mapsRows, searchText]);

  const appliedJobs = useMemo(() => jobs.filter((j) => j.stage === 'applied'), [jobs]);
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

  const visibleFollowUps =
    followFilter === 'due' ? dueFollowUps : followFilter === 'replied' ? repliedJobs : appliedJobs;

  const queuedAndDiscovered = useMemo(
    () =>
      jobs.filter(
        (j) =>
          j.stage !== 'applied' &&
          (queuedJobIds.includes(j.id) || j.stage === 'saved' || j.stage === 'evaluated' || j.stage === 'tailored')
      ),
    [jobs, queuedJobIds]
  );

  return (
    <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left: Architecture & Approval Guide */}
      <div className="lg:col-span-5 space-y-4">
        <div className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Smartphone className="w-5 h-5 text-[#15803D]" />
            <h1 className="text-lg font-semibold text-[#18181B]">Android Companion App Preview</h1>
          </div>
          <p className="text-xs text-[#52525B] leading-relaxed">
            This live mobile preview shows how the redesigned Android app works: <strong>Desktop/Backend</strong> handles heavy scraping and auto-apply, while your <strong>Phone</strong> stays fast, lightweight, and synced live with your Google Account for Calls, WhatsApp + CV, Call Prep, Follow-Ups, and Queue tracking.
          </p>
          <div className="border-t border-[#E4E4E7] pt-3 space-y-2 text-xs text-[#52525B]">
            <div className="flex items-center gap-2 text-[#18181B] font-medium">
              <UserCheck className="w-4 h-4 text-[#15803D]" />
              Google Account Live Sync: <span className="font-mono">{accountEmail || 'Not signed in'}</span>
            </div>
            <div>• <strong>Calls &amp; WhatsApp Tab:</strong> Ticking ✓ or updating Call Status syncs directly to the backend.</div>
            <div>• <strong>Call Prep via API:</strong> Generates statement-based Call Intro + Direct Ask without freezing the phone.</div>
            <div>• <strong>Follow-Ups &amp; Due:</strong> Send follow-up emails and mark replies straight from your phone.</div>
            <div>• <strong>Multi-Device Ready:</strong> Logging into this Google account on any Android phone shows this exact live data.</div>
          </div>
          <div className="pt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void loadLiveMaps()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingMaps ? 'animate-spin' : ''}`} />
              Sync Live Data
            </button>
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
            >
              Backend &amp; Tunnel Settings
            </button>
          </div>
          {syncNotice && <div className="text-[11px] text-[#15803D] font-medium">{syncNotice}</div>}
        </div>
      </div>

      {/* Right: Authentic Interactive Android Phone Frame (390px) */}
      <div className="lg:col-span-7 flex justify-center">
        <div className="w-full max-w-[390px] h-[760px] bg-[#0B111C] text-[#F4F4F5] rounded-[36px] border-[6px] border-[#27272A] shadow-2xl flex flex-col overflow-hidden">
          {/* Android Status Bar */}
          <div className="px-5 pt-2.5 pb-1.5 flex items-center justify-between text-[11px] text-[#94A3B8] bg-[#0E1523]">
            <span className="font-semibold text-[#F4F4F5]">Cadence Mobile</span>
            <div className="flex items-center gap-2">
              <Wifi className="w-3.5 h-3.5 text-[#4ADE80]" />
              <span>Live Sync</span>
            </div>
          </div>

          {/* App Header */}
          <div className="px-4 py-2.5 bg-[#131B2A] border-b border-[#263347] flex items-center justify-between">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-white truncate">
                {tab === 'calls'
                  ? 'Manual Calls & WhatsApp'
                  : tab === 'followups'
                  ? 'Follow-Ups & Due'
                  : tab === 'queue'
                  ? 'Apply Queue & Matches'
                  : 'Google Account & Sync'}
              </div>
              <div className="text-[10px] text-[#94A3B8] truncate">{accountEmail}</div>
            </div>
            <button
              type="button"
              onClick={() => void loadLiveMaps()}
              className="p-1.5 rounded-full bg-[#1E293B] text-[#E2E8F0]"
              title="Refresh live data"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingMaps ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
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

                <div className="text-[11px] text-[#94A3B8] flex items-center justify-between px-1">
                  <span>
                    Done: <strong className="text-white">{mapsRows.filter((r) => r.isDone).length}/{mapsRows.length}</strong>
                  </span>
                  <span>Synced to Google Account</span>
                </div>

                {filteredMaps.length === 0 ? (
                  <div className="bg-[#131B2A] border border-[#263347] rounded-lg p-6 text-center text-xs text-[#94A3B8]">
                    No Kolkata office leads yet. Run Google Maps Scraper on desktop to populate live leads here.
                  </div>
                ) : (
                  filteredMaps.map((row) => {
                    const prep = prepByRowId[row.id];
                    const cleanDigits = (row.phone || '').replace(/[^\d+]/g, '');
                    const waNum = normalizeWhatsAppPhone(row.phone);
                    const waUrl = waNum
                      ? `https://web.whatsapp.com/send?phone=${waNum}&text=${encodeURIComponent(buildWaMessage(row))}`
                      : '';
                    return (
                      <div
                        key={row.id}
                        className="bg-[#131B2A] border border-[#263347] rounded-xl p-3 space-y-2"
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
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <select
                            value={row.callStatus || 'Ready to Call'}
                            onChange={(e) => void updateOutreachBackend(row.id, { callStatus: e.target.value })}
                            className="px-2 py-1 text-[11px] bg-[#0E1523] border border-[#263347] rounded text-[#E2E8F0]"
                          >
                            <option value="Ready to Call">Ready to Call</option>
                            <option value="Called — No Answer">Called — No Answer</option>
                            <option value="Called — Follow Up">Called — Follow Up</option>
                            <option value="Email Sent">Email Sent</option>
                            <option value="Interview Scheduled">Interview</option>
                          </select>

                          {row.phone && (
                            <a
                              href={`tel:${cleanDigits}`}
                              onClick={() => void updateOutreachBackend(row.id, { callStatus: 'Called — Follow Up', isDone: true })}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#15803D] text-white rounded"
                            >
                              <Phone className="w-3 h-3" /> Call
                            </a>
                          )}

                          {waUrl && (
                            <a
                              href={waUrl}
                              target="_blank"
                              rel="noreferrer"
                              onClick={() => void updateOutreachBackend(row.id, { isDone: true })}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#064E3B] text-[#6EE7B7] border border-[#065F46] rounded"
                            >
                              <MessageCircle className="w-3 h-3" /> WhatsApp
                            </a>
                          )}

                          {row.hrEmail && (
                            <button
                              type="button"
                              disabled={emailSendingId === row.id}
                              onClick={() => void sendDirectApplicationEmail(row)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#0284C7] text-white rounded disabled:opacity-50"
                            >
                              {emailSendingId === row.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Mail className="w-3 h-3" />}
                              Email CV
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={prepLoadingId === row.id}
                            onClick={() => void generateCallPrep(row)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#1E293B] text-[#E2E8F0] rounded"
                          >
                            {prepLoadingId === row.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3 text-[#A78BFA]" />}
                            Call Prep
                          </button>
                        </div>

                        {prep && (
                          <div className="bg-[#0E1523] border border-[#263347] rounded-lg p-2.5 space-y-2 text-[11px]">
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

            {tab === 'followups' && (
              <>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setFollowFilter('due')}
                    className={`px-2.5 py-1 text-[11px] rounded-full font-medium ${followFilter === 'due' ? 'bg-[#38BDF8] text-[#090D16]' : 'bg-[#131B2A] text-[#94A3B8]'}`}
                  >
                    Due ({dueFollowUps.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setFollowFilter('all')}
                    className={`px-2.5 py-1 text-[11px] rounded-full font-medium ${followFilter === 'all' ? 'bg-[#38BDF8] text-[#090D16]' : 'bg-[#131B2A] text-[#94A3B8]'}`}
                  >
                    All ({appliedJobs.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setFollowFilter('replied')}
                    className={`px-2.5 py-1 text-[11px] rounded-full font-medium ${followFilter === 'replied' ? 'bg-[#38BDF8] text-[#090D16]' : 'bg-[#131B2A] text-[#94A3B8]'}`}
                  >
                    Replied ({repliedJobs.length})
                  </button>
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

            {tab === 'queue' && (
              <>
                {queuedAndDiscovered.length === 0 ? (
                  <div className="bg-[#131B2A] border border-[#263347] rounded-lg p-6 text-center text-xs text-[#94A3B8]">
                    Queue is empty. Jobs discovered or queued on desktop appear here automatically.
                  </div>
                ) : (
                  queuedAndDiscovered.map((job) => (
                    <div key={job.id} className="bg-[#131B2A] border border-[#263347] rounded-xl p-3 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-white truncate">{job.title}</div>
                          <div className="text-[11px] text-[#94A3B8] truncate">{job.company} · {job.location}</div>
                        </div>
                        <span className="px-2 py-0.5 text-[10px] rounded bg-[#1E293B] text-[#38BDF8] shrink-0">
                          {queuedJobIds.includes(job.id) ? 'Queued' : 'Saved'}
                        </span>
                      </div>
                      {job.sourceUrl && (
                        <a
                          href={job.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] text-[#38BDF8]"
                        >
                          Open Portal Posting <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  ))
                )}
              </>
            )}

            {tab === 'account' && (
              <div className="space-y-2.5 text-xs">
                <div className="bg-[#131B2A] border border-[#263347] rounded-xl p-3.5 space-y-1.5">
                  <div className="flex items-center gap-2 font-semibold text-white">
                    <ShieldCheck className="w-4 h-4 text-[#4ADE80]" />
                    Connected Google Account
                  </div>
                  <div className="font-mono text-[#38BDF8]">{accountEmail || 'Not signed in'}</div>
                  <p className="text-[11px] text-[#94A3B8]">
                    All Maps Call Leads, Call Prep scripts, Applied Follow-Ups, and Queue items sync live to this account. Sign in on any other Android device to access the same data instantly.
                  </p>
                </div>
                <div className="bg-[#131B2A] border border-[#263347] rounded-xl p-3.5 space-y-1">
                  <div className="font-semibold text-white">Role Target (Sanitized)</div>
                  <div className="text-[#E2E8F0]">{sanitizeEntryRole(profile.headline)}</div>
                </div>
              </div>
            )}
          </div>

          {/* Android Bottom Navigation */}
          <div className="bg-[#0E1523] border-t border-[#263347] px-2 py-1.5 grid grid-cols-4 gap-1 text-[10px]">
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
              onClick={() => setTab('followups')}
              className={`flex flex-col items-center py-1 rounded-lg ${tab === 'followups' ? 'text-[#38BDF8] bg-[#131B2A]' : 'text-[#94A3B8]'}`}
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
              Queue ({queuedAndDiscovered.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('account')}
              className={`flex flex-col items-center py-1 rounded-lg ${tab === 'account' ? 'text-[#38BDF8] bg-[#131B2A]' : 'text-[#94A3B8]'}`}
            >
              <UserCheck className="w-4 h-4 mb-0.5" />
              Account
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
