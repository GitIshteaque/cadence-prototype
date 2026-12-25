import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  Link2,
  Loader2,
  Play,
  RotateCcw,
  Search,
  Send,
  Trash2,
} from 'lucide-react';
import {
  pipelineApi,
  type LlmUsageSnapshot,
  type MasterAgentMemoryResponse,
  type MasterRuleAction,
  type MasterRunReportJobItem,
} from '../lib/pipelineApi';
import type { CandidateProfile, FollowUpRecord, JobApplication } from '../types/cadence';

interface OverviewViewProps {
  profile: CandidateProfile;
  profileReady: boolean;
  jobs: JobApplication[];
  queuedJobIds: string[];
  followUpRecords: Record<string, FollowUpRecord>;
  connectedPortalCount: number;
  connectedPortalNames: string[];
  isAutoApplying: boolean;
  autopilotBusy: boolean;
  autopilotNotice: string | null;
  masterMemoryRefreshTick: number;
  onRunMasterAutopilot: () => void;
  onStartAutoApplyAll: (targetJobs: JobApplication[]) => void;
  onNavigate: (view: 'profile' | 'discover' | 'queue' | 'followups' | 'interviews' | 'settings') => void;
  onOpenJob: (jobId: string) => void;
}

function formatRuleActionLabel(action: MasterRuleAction): string {
  if (action === 'prefer_portal') return 'Prioritize Portal';
  if (action === 'bypass_to_email') return 'Bypass to HR Email';
  if (action === 'auto_remove_dead_end') return 'Auto-Remove Dead-End';
  return 'Ask Before Proceeding';
}

function formatProviderName(provider?: string, model?: string): string {
  if (provider === 'freellmapi') return `Free LLM API${model && model !== 'auto' ? ` (${model})` : ''}`;
  if (provider === 'openrouter') return `OpenRouter (${model || 'free'})`;
  return `Gemini (${model || 'default'})`;
}

function formatReportOutcome(outcome: MasterRunReportJobItem['outcome']): { label: string; cls: string } {
  if (outcome === 'portal_and_email') return { label: 'Portal + HR Email', cls: 'text-[#15803D]' };
  if (outcome === 'portal_only') return { label: 'Portal Applied', cls: 'text-[#15803D]' };
  if (outcome === 'email_only') return { label: 'HR Email Sent', cls: 'text-[#B45309]' };
  if (outcome === 'qualification_skipped') return { label: 'Skipped (Qualification)', cls: 'text-[#B45309]' };
  if (outcome === 'suspicion_skipped') return { label: 'Skipped (Safety Notice)', cls: 'text-[#B45309]' };
  if (outcome === 'auto_removed') return { label: 'Dead-End Removed', cls: 'text-[#52525B]' };
  if (outcome === 'skipped') return { label: 'Skipped', cls: 'text-[#71717A]' };
  return { label: 'Needs Attention', cls: 'text-[#B91C1C]' };
}

export function OverviewView({
  profile,
  profileReady,
  jobs,
  queuedJobIds,
  followUpRecords,
  connectedPortalCount,
  connectedPortalNames,
  isAutoApplying,
  autopilotBusy,
  autopilotNotice,
  masterMemoryRefreshTick,
  onRunMasterAutopilot,
  onStartAutoApplyAll,
  onNavigate,
  onOpenJob,
}: OverviewViewProps) {
  const [masterMemory, setMasterMemory] = useState<MasterAgentMemoryResponse | null>(null);
  const [llmUsage, setLlmUsage] = useState<LlmUsageSnapshot | null>(null);
  const [teachInput, setTeachInput] = useState('');
  const [teaching, setTeaching] = useState(false);
  const [masterMsg, setMasterMsg] = useState<string | null>(null);
  const [reportExpanded, setReportExpanded] = useState(true);

  const loadMasterMemory = useCallback(async () => {
    try {
      const [memRes, usageRes] = await Promise.all([
        pipelineApi.getMasterAgentMemory(),
        pipelineApi.getLlmUsage().catch(() => null),
      ]);
      setMasterMemory(memRes.data);
      if (usageRes?.data) setLlmUsage(usageRes.data);
    } catch {
      // keep existing state on transient error
    }
  }, []);

  useEffect(() => {
    void loadMasterMemory();
  }, [loadMasterMemory, masterMemoryRefreshTick]);

  const firstName = useMemo(() => {
    const raw = (profile.fullName || '').trim();
    return raw ? raw.split(/\s+/)[0] : '';
  }, [profile.fullName]);

  const queuedJobs = useMemo(() => {
    const unappliedMap = new Map(
      jobs
        .filter(
          (j) =>
            !['applied', 'screening', 'interview', 'offer', 'signed', 'rejected', 'withdrawn'].includes(
              j.stage
            )
        )
        .map((j) => [j.id, j])
    );
    return queuedJobIds
      .map((id) => unappliedMap.get(id))
      .filter((j): j is JobApplication => Boolean(j));
  }, [jobs, queuedJobIds]);

  const appliedJobs = useMemo(
    () =>
      jobs
        .filter((j) => j.stage === 'applied')
        .sort((a, b) => String(b.appliedDate || '').localeCompare(String(a.appliedDate || ''))),
    [jobs]
  );

  const interviewCount = useMemo(
    () => jobs.filter((j) => ['screening', 'interview', 'offer', 'signed'].includes(j.stage)).length,
    [jobs]
  );

  const setupDone = profileReady && connectedPortalCount > 0 && (appliedJobs.length > 0 || queuedJobs.length > 0);

  async function handleTeachRule(e: React.FormEvent) {
    e.preventDefault();
    const text = teachInput.trim();
    if (!text) return;
    setTeaching(true);
    setMasterMsg(null);
    try {
      const { data } = await pipelineApi.teachMasterAgent(text);
      setMasterMemory((prev) => ({
        ...(prev || data.memory),
        ...data.memory,
      }));
      setTeachInput('');
      setMasterMsg(`Learned new rule for ${data.rule.target}: ${data.rule.summary}`);
    } catch (err) {
      setMasterMsg(err instanceof Error ? err.message : 'Could not save rule.');
    } finally {
      setTeaching(false);
    }
  }

  async function handleToggleSetting(
    key: 'autoBypassSignupWalls' | 'autoRemoveDeadEnds' | 'enforceQualificationCheck' | 'skipSuspiciousJobs'
  ) {
    if (!masterMemory) return;
    const nextValue = !masterMemory.settings[key];
    try {
      const { data } = await pipelineApi.updateMasterSettings({ [key]: nextValue });
      setMasterMemory((prev) => ({ ...(prev || data), ...data }));
    } catch {
      // ignore transient error
    }
  }

  async function handleDeleteRule(ruleId: string) {
    try {
      const updated = await pipelineApi.deleteMasterRule(ruleId);
      setMasterMemory((prev) => ({ ...(prev || updated), ...updated }));
    } catch {
      // ignore
    }
  }

  async function handleResetMemory() {
    try {
      const { data } = await pipelineApi.resetMasterMemory();
      setMasterMemory((prev) => ({ ...(prev || data), ...data }));
      setMasterMsg('Master Agent memory reset to default rules.');
    } catch {
      // ignore
    }
  }

  return (
    <div className="max-w-5xl mx-auto space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E4E4E7] pb-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#18181B]">
            {firstName ? `Welcome back, ${firstName}` : 'Home'}
          </h1>
          <p className="text-sm text-[#52525B] mt-1">
            Master Autopilot discovers fresh CV-matched jobs, learns from every log, bypasses dead-end walls, and applies hands-free.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate('profile')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
          >
            <FileText className="w-3.5 h-3.5" />
            {profileReady ? 'Edit Profile & CV' : 'Upload CV'}
          </button>
          <button
            type="button"
            onClick={() => onNavigate('discover')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
          >
            <Search className="w-3.5 h-3.5" />
            Find Jobs
          </button>
          <button
            type="button"
            disabled={isAutoApplying || autopilotBusy}
            onClick={onRunMasterAutopilot}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md transition-colors disabled:opacity-45 whitespace-nowrap"
          >
            {autopilotBusy || isAutoApplying ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            {autopilotBusy
              ? 'Master Autopilot Working...'
              : isAutoApplying
                ? 'Autopilot Running...'
                : 'Run Master Autopilot'}
          </button>
        </div>
      </div>

      {autopilotNotice && (
        <div className="p-3.5 bg-white border border-[#E4E4E7] rounded-md text-xs text-[#18181B]">
          {autopilotNotice}
        </div>
      )}

      {/* 3-Step Layman Getting Started Strip */}
      {!setupDone && (
        <section className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#18181B]">Quick 3-Step Setup</h2>
            <span className="text-xs text-[#71717A]">Do this once — then run Master Autopilot in 1 click</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <button
              type="button"
              onClick={() => onNavigate('profile')}
              className="text-left p-4 rounded-md border border-[#E4E4E7] hover:bg-[#F8F9FA] transition-colors space-y-1.5"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-[#18181B]">
                <span>1. Upload Your CV</span>
                {profileReady ? (
                  <CheckCircle2 className="w-4 h-4 text-[#15803D]" />
                ) : (
                  <ArrowRight className="w-3.5 h-3.5 text-[#71717A]" />
                )}
              </div>
              <p className="text-xs text-[#52525B] leading-relaxed">
                {profileReady
                  ? `${profile.skills.length} skills & experience saved.`
                  : 'Paste or upload your CV so every job matches your real skills.'}
              </p>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="text-left p-4 rounded-md border border-[#E4E4E7] hover:bg-[#F8F9FA] transition-colors space-y-1.5"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-[#18181B]">
                <span>2. Link Job Portals</span>
                {connectedPortalCount > 0 ? (
                  <CheckCircle2 className="w-4 h-4 text-[#15803D]" />
                ) : (
                  <Link2 className="w-3.5 h-3.5 text-[#71717A]" />
                )}
              </div>
              <p className="text-xs text-[#52525B] leading-relaxed">
                {connectedPortalCount > 0
                  ? `Connected: ${connectedPortalNames.join(', ')}.`
                  : 'Sync LinkedIn, Naukri, Apna & Internshala with 1-click Chrome Sync.'}
              </p>
            </button>

            <button
              type="button"
              onClick={onRunMasterAutopilot}
              className="text-left p-4 rounded-md border border-[#E4E4E7] hover:bg-[#F8F9FA] transition-colors space-y-1.5"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-[#18181B]">
                <span>3. Run Master Autopilot</span>
                {appliedJobs.length > 0 ? (
                  <CheckCircle2 className="w-4 h-4 text-[#15803D]" />
                ) : (
                  <Play className="w-3.5 h-3.5 text-[#71717A]" />
                )}
              </div>
              <p className="text-xs text-[#52525B] leading-relaxed">
                {appliedJobs.length > 0
                  ? `${appliedJobs.length} application${appliedJobs.length > 1 ? 's' : ''} submitted.`
                  : 'Automatically finds fresh roles, skips dead ends, and applies hands-free.'}
              </p>
            </button>
          </div>
        </section>
      )}

      {/* 4 Clean KPI Cards */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => onNavigate('settings')}
          className="text-left bg-white border border-[#E4E4E7] rounded-lg p-4 hover:bg-[#F8F9FA] transition-colors space-y-1"
        >
          <div className="text-xs text-[#71717A]">Connected Portals</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-[#18181B]">
            {connectedPortalCount}
          </div>
          <div className="text-xs text-[#52525B] truncate">
            {connectedPortalNames.length > 0 ? connectedPortalNames.join(' · ') : 'Link in Settings'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('queue')}
          className="text-left bg-white border border-[#E4E4E7] rounded-lg p-4 hover:bg-[#F8F9FA] transition-colors space-y-1"
        >
          <div className="text-xs text-[#71717A]">Ready in Queue</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-[#18181B]">
            {queuedJobs.length}
          </div>
          <div className="text-xs text-[#52525B]">Waiting to auto-apply</div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('followups')}
          className="text-left bg-white border border-[#E4E4E7] rounded-lg p-4 hover:bg-[#F8F9FA] transition-colors space-y-1"
        >
          <div className="text-xs text-[#71717A]">Applied &amp; Following Up</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-[#15803D]">
            {appliedJobs.length}
          </div>
          <div className="text-xs text-[#52525B]">Track HR replies</div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('interviews')}
          className="text-left bg-white border border-[#E4E4E7] rounded-lg p-4 hover:bg-[#F8F9FA] transition-colors space-y-1"
        >
          <div className="text-xs text-[#71717A]">Interviews &amp; Offers</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-[#18181B]">
            {interviewCount}
          </div>
          <div className="text-xs text-[#52525B]">Active prep packs</div>
        </button>
      </section>

      {/* Self-Learning Master Agent Memory & Rules */}
      <section className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Brain className="w-4 h-4 text-[#0F172A]" />
              <h2 className="text-sm font-semibold text-[#18181B]">
                Master Agent Memory &amp; Self-Learning Rules
              </h2>
            </div>
            <p className="text-xs text-[#71717A]">
              Learns automatically from every portal log, cancellation, and removal so you never repeat manual cleanup.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-[#52525B]">
            <span>
              Engine:{' '}
              <span className="font-medium text-[#18181B]">
                {formatProviderName(masterMemory?.activeLlmProvider, masterMemory?.activeLlmModel)}
              </span>
            </span>
            {llmUsage && (
              <>
                <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                <span
                  className={`font-mono tabular-nums font-medium ${
                    llmUsage.status === 'running' || llmUsage.status === 'healthy'
                      ? 'text-[#15803D]'
                      : llmUsage.status === 'rate_limited'
                        ? 'text-[#B45309]'
                        : llmUsage.status === 'error'
                          ? 'text-[#B91C1C]'
                          : 'text-[#52525B]'
                  }`}
                >
                  {llmUsage.status === 'running'
                    ? 'Running'
                    : llmUsage.status === 'healthy'
                      ? 'Active'
                      : llmUsage.status === 'rate_limited'
                        ? 'Rate Limited'
                        : llmUsage.status === 'error'
                          ? 'Error'
                          : 'Ready'}{' '}
                  ({Number(llmUsage.totalCalls || 0)} calls · {Number(llmUsage.totalTokens || 0).toLocaleString()} tok)
                </span>
              </>
            )}
            <button
              type="button"
              onClick={() => void handleResetMemory()}
              className="inline-flex items-center gap-1 text-[#71717A] hover:text-[#18181B]"
              title="Reset learned rules to defaults"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset
            </button>
          </div>
        </div>

        {/* Autonomous Behavior Toggles + Learned Counters */}
        {masterMemory && (
          <div className="flex flex-wrap items-center justify-between gap-3 py-2.5 border-y border-[#E4E4E7] text-xs">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <label className="inline-flex items-center gap-2 cursor-pointer text-[#18181B]">
                <input
                  type="checkbox"
                  checked={masterMemory.settings.enforceQualificationCheck !== false}
                  onChange={() => void handleToggleSetting('enforceQualificationCheck')}
                  className="rounded border-[#D4D4D8]"
                />
                <span>Skip jobs above my CV qualification</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-[#18181B]">
                <input
                  type="checkbox"
                  checked={masterMemory.settings.skipSuspiciousJobs !== false}
                  onChange={() => void handleToggleSetting('skipSuspiciousJobs')}
                  className="rounded border-[#D4D4D8]"
                />
                <span>Auto-skip suspicion/safety &amp; closed notices</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-[#18181B]">
                <input
                  type="checkbox"
                  checked={masterMemory.settings.autoBypassSignupWalls}
                  onChange={() => void handleToggleSetting('autoBypassSignupWalls')}
                  className="rounded border-[#D4D4D8]"
                />
                <span>Auto-bypass signup/firewall walls to HR email</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-[#18181B]">
                <input
                  type="checkbox"
                  checked={masterMemory.settings.autoRemoveDeadEnds}
                  onChange={() => void handleToggleSetting('autoRemoveDeadEnds')}
                  className="rounded border-[#D4D4D8]"
                />
                <span>Auto-remove dead-end jobs with no HR email</span>
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[#71717A] font-mono tabular-nums">
              <span>{masterMemory.learnedRules.length} rules</span>
              <span aria-hidden="true">·</span>
              <span>{masterMemory.learnedBrowserActions?.length || 0} learned clicks</span>
              <span aria-hidden="true">·</span>
              <span>{masterMemory.stats.autoBypassedCount} bypassed</span>
              <span aria-hidden="true">·</span>
              <span>{masterMemory.stats.autoRemovedCount} auto-removed</span>
            </div>
          </div>
        )}

        {/* Teach Master Agent Plain-English Instruction */}
        <form onSubmit={handleTeachRule} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
          <input
            type="text"
            value={teachInput}
            onChange={(e) => setTeachInput(e.target.value)}
            placeholder="Teach a rule, e.g. 'Skip Foundit portal and send HR email only' or 'Prioritize LinkedIn and Apna'"
            className="flex-1 min-w-[220px] px-3 py-2 text-xs border border-[#E4E4E7] rounded-md bg-white"
          />
          <button
            type="submit"
            disabled={teaching || !teachInput.trim()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-45 whitespace-nowrap shrink-0"
          >
            {teaching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            Teach Agent
          </button>
        </form>

        {masterMsg && <div className="text-xs text-[#15803D]">{masterMsg}</div>}

        {/* Active Learned Rules Table */}
        {masterMemory && masterMemory.learnedRules.length > 0 && (
          <div className="divide-y divide-[#E4E4E7] border-t border-[#E4E4E7]">
            {masterMemory.learnedRules.slice(0, 6).map((rule) => (
              <div key={rule.id} className="py-2.5 flex items-start justify-between gap-3 text-xs">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-semibold text-[#18181B]">{rule.target}</span>
                    <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                    <span
                      className={
                        rule.action === 'prefer_portal'
                          ? 'font-medium text-[#15803D]'
                          : rule.action === 'auto_remove_dead_end'
                            ? 'font-medium text-[#B91C1C]'
                            : 'font-medium text-[#B45309]'
                      }
                    >
                      {formatRuleActionLabel(rule.action)}
                    </span>
                    <span className="text-[#D4D4D8]" aria-hidden="true">·</span>
                    <span className="text-[#71717A]">
                      {rule.source === 'user_taught'
                        ? 'Taught by you'
                        : rule.source === 'auto_learned'
                          ? 'Learned from logs'
                          : 'Default policy'}
                    </span>
                  </div>
                  <p className="text-[#52525B] leading-relaxed">{rule.summary}</p>
                </div>
                {rule.source !== 'default' && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteRule(rule.id)}
                    title="Delete rule"
                    className="p-1 text-[#71717A] hover:text-[#B91C1C] shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Auto-Tailored Last Run Summary Report */}
      {masterMemory?.lastRunReport && (
        <section className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-[#18181B]">Last Run Summary Report</h2>
              <p className="text-xs text-[#52525B]">{masterMemory.lastRunReport.summaryHeadline}</p>
            </div>
            <div className="flex items-center gap-3 text-xs text-[#71717A] font-mono tabular-nums">
              <span>
                {new Date(masterMemory.lastRunReport.finishedAt).toLocaleString([], {
                  dateStyle: 'short',
                  timeStyle: 'short',
                })}
              </span>
              <span aria-hidden="true">·</span>
              <span>{masterMemory.lastRunReport.durationSec}s</span>
              <button
                type="button"
                onClick={() => setReportExpanded((v) => !v)}
                className="inline-flex items-center gap-1 font-sans text-xs font-medium text-[#18181B] hover:underline"
              >
                {reportExpanded ? (
                  <>
                    Hide details <ChevronUp className="w-3.5 h-3.5" />
                  </>
                ) : (
                  <>
                    View details <ChevronDown className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 py-3 border-y border-[#E4E4E7] text-xs">
            <div>
              <div className="text-[#71717A]">Portal Applied</div>
              <div className="text-base font-semibold font-mono tabular-nums text-[#15803D]">
                {masterMemory.lastRunReport.portalConfirmedCount}
              </div>
            </div>
            <div>
              <div className="text-[#71717A]">HR Emails Sent</div>
              <div className="text-base font-semibold font-mono tabular-nums text-[#18181B]">
                {masterMemory.lastRunReport.emailSentCount}
              </div>
            </div>
            <div>
              <div className="text-[#71717A]">Qualification Skipped</div>
              <div className="text-base font-semibold font-mono tabular-nums text-[#B45309]">
                {masterMemory.lastRunReport.qualificationSkippedCount}
              </div>
            </div>
            <div>
              <div className="text-[#71717A]">Safety Notice Skipped</div>
              <div className="text-base font-semibold font-mono tabular-nums text-[#B45309]">
                {masterMemory.lastRunReport.suspicionSkippedCount}
              </div>
            </div>
            <div>
              <div className="text-[#71717A]">Dead-Ends Removed</div>
              <div className="text-base font-semibold font-mono tabular-nums text-[#52525B]">
                {masterMemory.lastRunReport.autoRemovedCount}
              </div>
            </div>
          </div>

          {reportExpanded && masterMemory.lastRunReport.items.length > 0 && (
            <div className="divide-y divide-[#E4E4E7] max-h-72 overflow-y-auto">
              {masterMemory.lastRunReport.items.map((item, idx) => {
                const badge = formatReportOutcome(item.outcome);
                return (
                  <div
                    key={`${item.jobId}-${idx}`}
                    className="py-2.5 grid grid-cols-1 md:grid-cols-12 gap-2 text-xs items-start"
                  >
                    <div className="md:col-span-4 min-w-0">
                      <div className="font-semibold text-[#18181B] truncate">{item.company}</div>
                      <div className="text-[#52525B] truncate">{item.title}</div>
                    </div>
                    <div className="md:col-span-2 text-[#71717A] truncate">
                      <div>{item.portal || 'Portal'}</div>
                      <div className="text-[11px]">{item.qualificationCheck}</div>
                    </div>
                    <div className={`md:col-span-2 font-medium ${badge.cls}`}>{badge.label}</div>
                    <div className="md:col-span-4 text-[#52525B] break-words">
                      {item.actionsTaken}
                      {item.emailTo ? ` (${item.emailTo})` : ''}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Two-Column Action Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left: Apply Queue Preview */}
        <section className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#18181B]">Up Next in Apply Queue</h2>
              <p className="text-xs text-[#71717A]">Submits on portal then emails HR automatically.</p>
            </div>
            {queuedJobs.length > 0 && (
              <button
                type="button"
                disabled={isAutoApplying}
                onClick={() => onStartAutoApplyAll(queuedJobs)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md disabled:opacity-45"
              >
                <Play className="w-3 h-3" />
                Auto-Apply All
              </button>
            )}
          </div>

          {queuedJobs.length === 0 ? (
            <div className="py-8 text-center border-t border-[#E4E4E7] space-y-2.5">
              <p className="text-xs text-[#71717A]">No jobs queued right now.</p>
              <button
                type="button"
                onClick={() => onNavigate('discover')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#18181B] border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA]"
              >
                Find Fresh Jobs
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#E4E4E7] border-t border-[#E4E4E7]">
              {queuedJobs.slice(0, 5).map((job) => (
                <div key={job.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onOpenJob(job.id)}
                      className="text-sm font-medium text-[#18181B] hover:underline truncate block text-left"
                    >
                      {job.title}
                    </button>
                    <div className="text-xs text-[#71717A] truncate">
                      {job.company} · {job.location || 'India'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('queue')}
                    className="text-xs font-medium text-[#0F172A] hover:underline shrink-0"
                  >
                    Queue
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Right: Recent Follow-Ups */}
        <section className="bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#18181B]">Recent Applications</h2>
              <p className="text-xs text-[#71717A]">Confirmed submissions ready for HR follow-ups.</p>
            </div>
            {appliedJobs.length > 0 && (
              <button
                type="button"
                onClick={() => onNavigate('followups')}
                className="text-xs font-medium text-[#52525B] hover:text-[#18181B] underline underline-offset-2"
              >
                View all ({appliedJobs.length})
              </button>
            )}
          </div>

          {appliedJobs.length === 0 ? (
            <div className="py-8 text-center border-t border-[#E4E4E7]">
              <p className="text-xs text-[#71717A]">
                Your submitted applications will appear here automatically after Auto-Apply completes.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#E4E4E7] border-t border-[#E4E4E7]">
              {appliedJobs.slice(0, 5).map((job) => {
                const rec = followUpRecords[job.id];
                return (
                  <div key={job.id} className="py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onOpenJob(job.id)}
                        className="text-sm font-medium text-[#18181B] hover:underline truncate block text-left"
                      >
                        {job.title}
                      </button>
                      <div className="text-xs text-[#71717A] truncate">
                        {job.company} · {rec?.emailSent ? 'Portal & HR Email Sent' : 'Portal Applied'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigate('followups')}
                      className="text-xs font-medium text-[#15803D] hover:underline shrink-0"
                    >
                      Follow Up
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
