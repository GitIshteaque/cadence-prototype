import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Bot,
  Check,
  ExternalLink,
  FileSpreadsheet,
  ListPlus,
  Loader2,
  Mail,
  Search,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { pipelineApi } from '../lib/pipelineApi';
import {
  APPLICATION_STAGES,
  sanitizeSafeHttpUrl,
  type ApplicationStage,
  type FollowUpRecord,
  type JobApplication,
} from '../types/cadence';

interface PipelineTableViewProps {
  jobs: JobApplication[];
  profileReady: boolean;
  evaluatingId: string | null;
  queuedJobIds: string[];
  followUpRecords?: Record<string, FollowUpRecord>;
  candidateName?: string;
  onOpenJob: (jobId: string) => void;
  onEvaluateJob: (job: JobApplication) => Promise<void>;
  onToggleQueue: (jobId: string) => Promise<void>;
  onStageChange: (job: JobApplication, stage: ApplicationStage) => Promise<void>;
  onDeleteJob: (job: JobApplication) => Promise<void>;
  onGoDiscover: () => void;
  onLaunchBrowserAgent?: (jobId: string) => void;
}

type FilterGroup = 'all' | 'prep' | 'active' | 'closed';
type SortKey = 'score' | 'recent' | 'company';

function verdictTone(verdict?: string) {
  if (verdict === 'Strong Match') return 'text-[#15803D]';
  if (verdict === 'Worth Tailoring') return 'text-[#0F172A]';
  if (verdict === 'Stretch') return 'text-[#B45309]';
  if (verdict === 'Skip') return 'text-[#B91C1C]';
  return 'text-[#71717A]';
}

export function PipelineTableView({
  jobs,
  profileReady,
  evaluatingId,
  queuedJobIds,
  followUpRecords,
  candidateName,
  onOpenJob,
  onEvaluateJob,
  onToggleQueue,
  onStageChange,
  onDeleteJob,
  onGoDiscover,
  onLaunchBrowserAgent,
}: PipelineTableViewProps) {
  const [filterGroup, setFilterGroup] = useState<FilterGroup>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('score');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const queuedSet = useMemo(() => new Set(queuedJobIds), [queuedJobIds]);

  async function handleExportExcel() {
    setExportingExcel(true);
    setExportMessage(null);
    try {
      const filename = await pipelineApi.downloadApplicationsExcel({
        jobs: filteredJobs.length > 0 ? filteredJobs : jobs,
        followUpRecords,
        candidateName,
      });
      setExportMessage(`Downloaded ${filename} with clickable portal links & follow-up status.`);
    } catch (err) {
      setExportMessage(err instanceof Error ? err.message : 'Excel export failed.');
    } finally {
      setExportingExcel(false);
    }
  }

  const stageGroupMap = useMemo(() => {
    const map = new Map<ApplicationStage, 'prep' | 'active' | 'closed'>();
    APPLICATION_STAGES.forEach((s) => map.set(s.id, s.group));
    return map;
  }, []);

  const filteredJobs = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const list = jobs.filter((job) => {
      if (filterGroup !== 'all' && stageGroupMap.get(job.stage) !== filterGroup) return false;
      if (!q) return true;
      return (
        job.title.toLowerCase().includes(q) ||
        job.company.toLowerCase().includes(q) ||
        job.location.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortKey === 'score') {
        return (b.fitScore ?? -1) - (a.fitScore ?? -1);
      }
      if (sortKey === 'company') {
        return a.company.localeCompare(b.company);
      }
      return 0; // already ordered by updatedAt desc from Firestore
    });
  }, [jobs, filterGroup, searchTerm, sortKey, stageGroupMap]);

  if (jobs.length === 0) {
    return (
      <div className="max-w-3xl mx-auto mt-12 bg-white border border-[#E4E4E7] rounded-lg p-10 text-center space-y-4">
        <h2 className="text-lg font-semibold text-[#18181B]">Your job pipeline is empty</h2>
        <p className="text-sm text-[#52525B] max-w-md mx-auto leading-relaxed">
          Start by discovering live openings, pasting a career page URL, or dropping in a job description. Then run
          Hard-Gate Fit Ranking to focus only on high-probability roles.
        </p>
        <div className="pt-2">
          <button
            type="button"
            onClick={onGoDiscover}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B]"
          >
            Add Your First Role
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-5 pb-16">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E4E4E7] pb-5">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[#18181B]">Applications & Ranking</h1>
          <p className="text-sm text-[#52525B]">
            Prioritize roles by hard-gate clearance and fit score before investing time in tailoring.
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-white border border-[#E4E4E7] rounded-md self-start sm:self-auto">
          {(
            [
              { id: 'all', label: `All (${jobs.length})` },
              {
                id: 'prep',
                label: `Prep (${jobs.filter((j) => stageGroupMap.get(j.stage) === 'prep').length})`,
              },
              {
                id: 'active',
                label: `Active (${jobs.filter((j) => stageGroupMap.get(j.stage) === 'active').length})`,
              },
              {
                id: 'closed',
                label: `Closed (${jobs.filter((j) => stageGroupMap.get(j.stage) === 'closed').length})`,
              },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilterGroup(item.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap tabular-nums ${
                filterGroup === item.id
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Filter & Sort Controls */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Filter by role, company, or location..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A]"
          />
        </div>
        <div className="flex items-center flex-wrap gap-2">
          <button
            type="button"
            disabled={exportingExcel}
            onClick={() => void handleExportExcel()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#15803D] bg-[#F0FDF4] border border-[#BBF7D0] rounded-md hover:bg-[#DCFCE7] disabled:opacity-50 whitespace-nowrap"
          >
            {exportingExcel ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5" />}
            {exportingExcel ? 'Building Excel...' : 'Export Excel (.xlsx)'}
          </button>
          <span className="text-xs text-[#52525B]">Sort by</span>
          <select
            value={sortKey}
            onChange={(e) => setSortKey(e.target.value as SortKey)}
            className="px-2.5 py-1.5 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md"
          >
            <option value="score">Fit Score (High to Low)</option>
            <option value="recent">Recently Updated</option>
            <option value="company">Company (A–Z)</option>
          </select>
        </div>
      </div>

      {exportMessage && (
        <div className="p-3 bg-[#F0FDF4] border border-[#BBF7D0] rounded-md text-xs text-[#15803D] flex items-center justify-between gap-2">
          <span>{exportMessage}</span>
          <button
            type="button"
            onClick={() => setExportMessage(null)}
            className="text-[#15803D]/70 hover:text-[#15803D]"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* High-Density Editorial Table */}
      <div className="bg-white border border-[#E4E4E7] rounded-lg overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[#E4E4E7] bg-[#F8F9FA] text-xs font-medium text-[#52525B]">
              <th className="py-3 px-4">Role & Company</th>
              <th className="py-3 px-4 text-right whitespace-nowrap">Fit Score</th>
              <th className="py-3 px-4 whitespace-nowrap">Verdict</th>
              <th className="py-3 px-4 whitespace-nowrap">Materials</th>
              <th className="py-3 px-4 whitespace-nowrap">Stage</th>
              <th className="py-3 px-4 text-right whitespace-nowrap">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E4E4E7] text-sm">
            {filteredJobs.map((job) => {
              const isEvaluating = evaluatingId === job.id;
              const isLocked = job.stage === 'signed';
              const isQueued = queuedSet.has(job.id);
              const canQueue = ['saved', 'evaluated', 'tailored'].includes(job.stage);
              const safeUrl = sanitizeSafeHttpUrl(job.sourceUrl);
              return (
                <tr key={job.id} className="hover:bg-[#F8F9FA]/70 transition-colors">
                  <td className="py-3.5 px-4 max-w-sm">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenJob(job.id)}
                        className="text-left group block min-w-0 flex-1"
                      >
                        <div className="font-medium text-[#18181B] group-hover:underline underline-offset-2 truncate">
                          {job.title}
                        </div>
                        <div className="text-xs text-[#52525B] truncate mt-0.5">
                          {job.company} · {job.location} · {job.workMode}
                        </div>
                        {job.contactEmail && (
                          <div className="inline-flex items-center gap-1 text-[11px] font-mono text-[#15803D] truncate mt-0.5">
                            <Mail className="w-3 h-3 shrink-0" />
                            <span className="truncate">{job.contactEmail}</span>
                          </div>
                        )}
                      </button>
                      {safeUrl && (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Open original job portal"
                          className="p-1 text-[#71717A] hover:text-[#0F172A] shrink-0"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </div>
                  </td>

                  <td className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                    {job.fitScore >= 0 ? (
                      <span
                        className={`font-semibold ${
                          job.fitScore >= 75
                            ? 'text-[#15803D]'
                            : job.fitScore >= 55
                              ? 'text-[#18181B]'
                              : 'text-[#B91C1C]'
                        }`}
                      >
                        {job.fitScore}/100
                      </span>
                    ) : (
                      <span className="text-[#A1A1AA]">—</span>
                    )}
                  </td>

                  <td className="py-3.5 px-4 text-xs whitespace-nowrap">
                    {job.evaluation ? (
                      <span className={`font-medium ${verdictTone(job.evaluation.verdict)}`}>
                        {job.evaluation.verdict}
                        {!job.evaluation.hardGatesPassed && ' · Gate Failed'}
                      </span>
                    ) : (
                      <span className="text-[#71717A]">Unranked</span>
                    )}
                  </td>

                  <td className="py-3.5 px-4 text-xs text-[#52525B] whitespace-nowrap font-mono tabular-nums">
                    {[
                      job.tailoredPackage ? 'CV' : null,
                      job.reviewAudit ? `ATS ${job.reviewAudit.atsScore}%` : null,
                      job.interviewPrep ? 'Prep' : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') || '—'}
                  </td>

                  <td className="py-3.5 px-4 whitespace-nowrap">
                    {isLocked ? (
                      <span className="text-xs font-semibold text-[#15803D]">Signed Contract</span>
                    ) : (
                      <select
                        value={job.stage}
                        onChange={(e) => onStageChange(job, e.target.value as ApplicationStage)}
                        aria-label={`Change stage for ${job.title}`}
                        className="px-2 py-1 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded"
                      >
                        {APPLICATION_STAGES.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>

                  <td className="py-3.5 px-4 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2">
                      {safeUrl && onLaunchBrowserAgent && !isLocked && job.stage !== 'applied' && (
                        <button
                          type="button"
                          onClick={() => onLaunchBrowserAgent(job.id)}
                          title="Open direct job link in Persistent Browser Agent"
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-[#18181B] bg-[#F8F9FA] border border-[#E4E4E7] rounded hover:bg-[#F1F5F9]"
                        >
                          <Bot className="w-3 h-3" />
                          Agent
                        </button>
                      )}
                      {canQueue && (
                        <button
                          type="button"
                          onClick={() => void onToggleQueue(job.id)}
                          title={isQueued ? 'Remove from Auto-Send Queue' : 'Add to Auto-Send Queue'}
                          className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium border rounded ${
                            isQueued
                              ? 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]'
                              : 'text-[#18181B] bg-white border-[#E4E4E7] hover:bg-[#F8F9FA]'
                          }`}
                        >
                          {isQueued ? <Check className="w-3 h-3" /> : <ListPlus className="w-3 h-3" />}
                          {isQueued ? 'Queued' : 'Queue'}
                        </button>
                      )}
                      {job.fitScore < 0 && !isLocked && (
                        <button
                          type="button"
                          disabled={isEvaluating || !profileReady}
                          title={!profileReady ? 'Complete your Candidate Profile first' : 'Evaluate fit'}
                          onClick={() => onEvaluateJob(job)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded hover:bg-[#F8F9FA] disabled:opacity-50"
                        >
                          {isEvaluating ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Sparkles className="w-3 h-3" />
                          )}
                          Evaluate
                        </button>
                      )}
                      {!isLocked && job.stage !== 'rejected' && (
                        <button
                          type="button"
                          title={`Reject ${job.title}`}
                          onClick={() => void onStageChange(job, 'rejected')}
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-[#B91C1C] bg-white border border-[#E4E4E7] rounded hover:bg-[#FEF2F2] hover:border-[#B91C1C]/30"
                        >
                          <XCircle className="w-3 h-3" />
                          Reject
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenJob(job.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-[#0F172A] rounded hover:bg-[#1E293B]"
                      >
                        Studio
                        <ArrowRight className="w-3 h-3" />
                      </button>
                      {confirmDeleteId === job.id ? (
                        <button
                          type="button"
                          onClick={async () => {
                            await onDeleteJob(job);
                            setConfirmDeleteId(null);
                          }}
                          className="px-2 py-1 text-xs font-medium text-white bg-[#B91C1C] rounded"
                        >
                          Confirm
                        </button>
                      ) : (
                        <button
                          type="button"
                          aria-label={`Delete ${job.title}`}
                          onClick={() => setConfirmDeleteId(job.id)}
                          className="p-1.5 text-[#71717A] hover:text-[#B91C1C]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {filteredJobs.length === 0 && (
              <tr>
                <td colSpan={6} className="py-10 text-center text-sm text-[#71717A]">
                  No applications match your current filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
